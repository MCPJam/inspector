import { awaitWithSignal } from "./abort-signal.js";
import { nodeBackendFetch } from "./deployment/node-backend-fetch.js";
import {
  extractNodeErrno,
  RETRYABLE_NODE_ERROR_CODES,
} from "./error-describer/node-errno.js";
import { PlatformAuthConnectionError } from "./platform-auth-errors.js";
import { waitUnlessAborted } from "./platform/rate-limit-retry.js";

/**
 * Every caller of this transport sends to MCPJam's own API, so a redirect is
 * refused rather than followed with the credential and headers.
 */
const sendToMcpjam = nodeBackendFetch();

/** Shared bounded transport for ingestion and artifact uploads. */
export interface ReportingTransportOptions {
  timeoutMs: number;
  retryTimeoutMs?: number;
  retryDelaysMs: number[];
  operationTimeoutMs?: number;
  /** Admission calls must check elapsed time before sending or accepting work. */
  enforceElapsedDeadline?: boolean;
  /** Optional caller-provided absolute ceiling, in addition to the per-request budget. */
  deadlineAt?: number;
  signal?: AbortSignal;
  maxResponseBytes?: number;
  maxRequestBytes?: number;
  maxArtifactBytes?: number;
}

export class ReportingProtocolError extends Error {}
class ReportingConnectionError extends Error {}
export class ReportingHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: Record<string, unknown>,
    public readonly retryAfterMs?: number,
    public readonly bodyReadable = true
  ) {
    super(`Reporting request failed with status ${status}`);
  }
}

export function isTemporaryReportingRateLimit(
  error: ReportingHttpError
): boolean {
  return (
    error.status === 429 &&
    (error.bodyReadable || error.retryAfterMs !== undefined) &&
    error.body.details === undefined &&
    (error.body.code === undefined || error.body.code === "RATE_LIMITED")
  );
}

export function shouldRetryEvalRequest(
  error: ReportingHttpError,
  deadlineAt: number
): boolean {
  return (
    (error.status >= 500 || isTemporaryReportingRateLimit(error)) &&
    (error.retryAfterMs ?? 0) < deadlineAt - Date.now()
  );
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function retryAfterMs(
  value: string | null | undefined,
  now = Date.now()
): number | undefined {
  if (!value) return undefined;
  const seconds = /^\d+(?:\.\d+)?$/.test(value.trim())
    ? Number(value) * 1000
    : NaN;
  const result = Number.isFinite(seconds) ? seconds : Date.parse(value) - now;
  return Number.isFinite(result) && result >= 0 ? result : undefined;
}

async function sendReportingRequest(
  url: string,
  init: RequestInit
): Promise<Response> {
  try {
    return await sendToMcpjam(url, init);
  } catch (error) {
    // Fetch can reject with a TypeError from outside the runner's realm.
    const code = extractNodeErrno(error);
    if (
      (record(error) && error.name === "TypeError") ||
      (code !== undefined && RETRYABLE_NODE_ERROR_CODES.has(code))
    )
      throw new ReportingConnectionError("Could not reach MCPJam", {
        cause: error,
      });
    throw error;
  }
}

function reportingTimeout(scope: "operation" | "request"): DOMException {
  return new DOMException(
    `Reporting ${scope} deadline exceeded`,
    "TimeoutError"
  );
}

async function readBody(
  response: Response,
  maxBytes: number
): Promise<Record<string, unknown>> {
  const length = Number(response.headers?.get("content-length"));
  if (Number.isFinite(length) && length > maxBytes)
    throw new ReportingProtocolError(
      "Reporting response exceeds the configured byte limit"
    );
  let value: unknown;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const next = await reader.read().catch((error: unknown) => {
          throw new ReportingConnectionError(
            "MCPJam response was interrupted",
            {
              cause: error,
            }
          );
        });
        if (next.done) break;
        size += next.value.byteLength;
        if (size > maxBytes)
          throw new ReportingProtocolError(
            "Reporting response exceeds the configured byte limit"
          );
        chunks.push(next.value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      value = JSON.parse(new TextDecoder().decode(bytes));
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  } else {
    // Support custom fetch implementations without a streaming body.
    value = await response.json();
    if (Buffer.byteLength(JSON.stringify(value) ?? "") > maxBytes)
      throw new ReportingProtocolError(
        "Reporting response exceeds the configured byte limit"
      );
  }
  if (!record(value))
    throw new ReportingProtocolError(
      "Invalid reporting response: expected a JSON object"
    );
  return value;
}

export async function reportingRequest<T>(
  options: ReportingTransportOptions,
  url: string,
  init: RequestInit,
  validate: (body: Record<string, unknown>) => T,
  shouldRetryHttp: (error: ReportingHttpError) => boolean,
  onAttempt?: (attempt: number) => void,
  prepareRequest?: () => Promise<RequestInit>
): Promise<T> {
  options.signal?.throwIfAborted();
  const beganAt = Date.now();
  const configuredBudget = options.operationTimeoutMs ?? 60_000;
  const endAt = Math.min(
    beganAt + configuredBudget,
    options.deadlineAt ?? Infinity
  );
  const budget = Math.ceil(endAt - beganAt);
  const operationTimeout = reportingTimeout("operation");
  if (budget <= 0) throw operationTimeout;
  const maxBytes = options.maxResponseBytes ?? 4 * 1024 * 1024;
  for (const [name, value] of Object.entries({
    timeoutMs: options.timeoutMs,
    retryTimeoutMs: options.retryTimeoutMs ?? options.timeoutMs,
    operationTimeoutMs: budget,
    maxResponseBytes: maxBytes,
  })) {
    if (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647)
      throw new ReportingProtocolError(`Invalid reporting ${name}`);
  }
  if (
    options.retryDelaysMs.length > 10 ||
    options.retryDelaysMs.some(
      (value) => !Number.isFinite(value) || value < 0 || value > 60_000
    )
  )
    throw new ReportingProtocolError("Invalid reporting retry delays");
  const operation = new AbortController();
  // A timeout stops waiting, but cannot cancel an arbitrary auth callback.
  // Retry the same pending credential work until it settles, so rotating
  // refresh tokens cannot be consumed concurrently by this operation.
  let pendingPreparation: Promise<RequestInit> | undefined;
  const prepare = () => {
    if (!prepareRequest) return undefined;
    if (!pendingPreparation) {
      pendingPreparation = prepareRequest().finally(() => {
        pendingPreparation = undefined;
      });
    }
    return pendingPreparation;
  };
  const cancel = () => operation.abort(options.signal?.reason);
  if (options.signal?.aborted) cancel();
  options.signal?.addEventListener("abort", cancel, { once: true });
  const deadline = setTimeout(() => operation.abort(operationTimeout), budget);
  const remaining = () => {
    operation.signal.throwIfAborted();
    if (!options.enforceElapsedDeadline) return budget;
    const time = Math.ceil(endAt - Date.now());
    if (time <= 0) throw operationTimeout;
    return time;
  };
  try {
    for (let attempt = 0; ; attempt++) {
      const timeout = Math.min(
        remaining(),
        attempt === 0
          ? options.timeoutMs
          : (options.retryTimeoutMs ?? options.timeoutMs)
      );
      const attemptEndAt = Date.now() + timeout;
      onAttempt?.(attempt + 1);
      const controller = new AbortController();
      const cancelAttempt = () => controller.abort(operation.signal.reason);
      if (operation.signal.aborted) cancelAttempt();
      operation.signal.addEventListener("abort", cancelAttempt, { once: true });
      const requestTimeout = reportingTimeout("request");
      const timer = setTimeout(() => controller.abort(requestTimeout), timeout);
      let retryDelay: number | undefined;
      try {
        const result = await awaitWithSignal(
          (async () => {
            const prepared = await prepare();
            remaining();
            controller.signal.throwIfAborted();
            if (options.enforceElapsedDeadline && Date.now() >= attemptEndAt)
              throw requestTimeout;
            const response = await sendReportingRequest(url, {
              ...init,
              ...prepared,
              signal: controller.signal,
            });
            let body: Record<string, unknown>;
            try {
              body = await readBody(response, maxBytes);
            } catch (error) {
              if (!response.ok)
                throw new ReportingHttpError(
                  response.status,
                  {},
                  retryAfterMs(response.headers?.get("retry-after")),
                  false
                );
              if (
                error instanceof ReportingProtocolError ||
                error instanceof ReportingConnectionError
              )
                throw error;
              throw new ReportingProtocolError(
                "Invalid reporting response: malformed JSON"
              );
            }
            if (!response.ok)
              throw new ReportingHttpError(
                response.status,
                body,
                retryAfterMs(response.headers?.get("retry-after"))
              );
            return validate(body);
          })(),
          controller.signal
        );
        remaining();
        controller.signal.throwIfAborted();
        if (options.enforceElapsedDeadline && Date.now() >= attemptEndAt)
          throw requestTimeout;
        return result;
      } catch (error) {
        // The caller and the overall deadline outrank an attempt timer or a
        // transport failure arriving at the same time.
        remaining();
        const retryable =
          error instanceof ReportingHttpError
            ? shouldRetryHttp(error)
            : error === requestTimeout ||
              controller.signal.reason === requestTimeout ||
              error instanceof ReportingConnectionError ||
              error instanceof PlatformAuthConnectionError;
        if (!retryable || attempt >= options.retryDelaysMs.length) throw error;
        const base = options.retryDelaysMs[attempt];
        const advertised =
          error instanceof ReportingHttpError ? error.retryAfterMs : undefined;
        if (advertised !== undefined) {
          const spread = options.enforceElapsedDeadline
            ? Math.max(0, Math.min(base * 0.2, remaining() - advertised - 1))
            : 0;
          retryDelay = advertised + Math.floor(Math.random() * spread);
        } else {
          retryDelay = Math.max(
            0,
            base + Math.floor((Math.random() * 2 - 1) * base * 0.2)
          );
        }
      } finally {
        clearTimeout(timer);
        controller.abort();
        operation.signal.removeEventListener("abort", cancelAttempt);
      }
      await waitUnlessAborted(
        Math.min(retryDelay ?? 0, remaining()),
        operation.signal
      );
    }
  } finally {
    clearTimeout(deadline);
    options.signal?.removeEventListener("abort", cancel);
  }
}
