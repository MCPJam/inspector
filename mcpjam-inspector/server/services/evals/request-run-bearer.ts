import { decodeJwt } from "jose";
import type { Context } from "hono";
import { prepareBackgroundRequestAuthorization } from "../chat-turn/persistence-authorization.js";
import { BEARER_REFUSED_PREFIX, type RenewingBearer, type RunBearer } from "../../utils/run-bearer.js";
import { HOSTED_MODE } from "../../config.js";
import { isOrgBoundCredential } from "../../utils/org-bound-credential.js";
import {
  authorizeDetachedSuiteRunDispatch,
  isSessionListUnavailable,
} from "../../utils/v1-convex-token.js";
import type { TurnDispatchScope } from "../turn-authorization.js";

const MIN_RENEW_DELAY_MS = 2_000;
const MIN_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 15_000;
const MIN_RETRY_WINDOW_MS = 2_000;
const REFUSED_STATUSES = new Set([400, 401, 403, 404, 409]);
const REFUSED_CODES = new Set([
  "AUTHORIZATION_REQUIRED",
  "CONFLICT",
  "FORBIDDEN",
  "NOT_FOUND",
  "PERMISSION_DENIED",
  "SESSION_REVOKED",
  "UNAUTHORIZED",
]);

export interface RequestRunBearer extends RenewingBearer {
  stop(): void;
}

function tokenFromAuthorization(authorization: string): string {
  const prefix = "Bearer ";
  if (!authorization.startsWith(prefix) || authorization.length === prefix.length) {
    throw new Error("Background run authorization did not return a bearer token.");
  }
  return authorization.slice(prefix.length);
}

function expirationOf(token: string): number {
  const { exp } = decodeJwt(token);
  if (typeof exp !== "number" || !Number.isFinite(exp)) {
    throw new Error("Background run bearer has no valid expiry.");
  }
  return exp * 1_000;
}

function valueOf(value: unknown, key: string): unknown {
  if (!value || (typeof value !== "object" && typeof value !== "function")) {
    return undefined;
  }
  return Reflect.get(value, key);
}

function errorChain(error: unknown): unknown[] {
  const values: unknown[] = [];
  const seen = new Set<unknown>();
  let current = error;
  while (current !== undefined && current !== null && !seen.has(current)) {
    values.push(current);
    seen.add(current);
    current = valueOf(current, "cause");
  }
  return values;
}

function statusOf(error: unknown): number | undefined {
  for (const item of errorChain(error)) {
    const status = valueOf(item, "status") ?? valueOf(item, "statusCode") ?? valueOf(valueOf(item, "response"), "status");
    if (typeof status === "number" && Number.isInteger(status)) return status;
  }
  return undefined;
}

function codeOf(error: unknown): string | undefined {
  for (const item of errorChain(error)) {
    const candidates = [
      valueOf(item, "code"),
      valueOf(valueOf(item, "data"), "code"),
      valueOf(valueOf(item, "details"), "reason"),
      valueOf(valueOf(valueOf(item, "response"), "data"), "code"),
    ];
    for (const candidate of candidates) {
      if (typeof candidate === "string" && REFUSED_CODES.has(candidate.toUpperCase())) {
        return candidate.toUpperCase();
      }
    }
  }
  return undefined;
}

function refusalOf(error: unknown): string | undefined {
  const code = codeOf(error);
  if (code) return `code_${code}`;
  const status = statusOf(error);
  return status !== undefined && REFUSED_STATUSES.has(status)
    ? `http_${status}`
    : undefined;
}

export async function startRequestRunBearer(
  getAuthorization: () => Promise<string>,
  now: () => number = Date.now,
  authorizeBeforeDispatch?: (
    authorization: string,
    scope: TurnDispatchScope,
  ) => Promise<void>,
  initialAuthorizationFallback?: string,
): Promise<RequestRunBearer> {
  let authorization: string;
  try {
    authorization = await getAuthorization();
  } catch (error) {
    if (!initialAuthorizationFallback || !isSessionListUnavailable(error)) {
      throw error;
    }
    authorization = initialAuthorizationFallback;
  }
  let token = tokenFromAuthorization(authorization);
  let lastAuthorization = authorization;
  let expiresAt = expirationOf(token);
  if (expiresAt <= now()) throw new Error("Background run bearer is already expired.");

  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let refusal: string | undefined;
  let refusalCause: unknown;
  const listeners = new Set<(token: string) => void>();

  const schedule = (delayMs: number) => {
    if (stopped || refusal) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void renew(), Math.max(1, delayMs));
    timer.unref?.();
  };

  const refuse = (reason: string, cause?: unknown) => {
    refusal = reason;
    refusalCause = cause;
  };

  const scheduleRenewal = () => {
    const remaining = expiresAt - now();
    const delayMs = Math.min(
      Math.max(MIN_RENEW_DELAY_MS, remaining / 2),
      remaining - MIN_RETRY_WINDOW_MS,
    );
    if (delayMs <= 0) {
      refuse("renewal_expired");
      return;
    }
    schedule(delayMs);
  };

  const renew = async () => {
    if (stopped || refusal) return;
    let authorization: string;
    try {
      authorization = await getAuthorization();
    } catch (error) {
      if (stopped || refusal) return;
      const reason = refusalOf(error);
      if (reason) {
        refuse(reason, error);
        return;
      }
      const remaining = expiresAt - now();
      if (remaining <= MIN_RETRY_WINDOW_MS) {
        refuse("renewal_expired", error);
        return;
      }
      schedule(Math.min(MAX_RETRY_DELAY_MS, Math.max(MIN_RETRY_DELAY_MS, remaining / 2)));
      return;
    }
    if (stopped || refusal) return;

    let nextToken: string;
    let nextExpiration: number;
    try {
      nextToken = tokenFromAuthorization(authorization);
      nextExpiration = expirationOf(nextToken);
    } catch (error) {
      refuse("invalid_authorization", error);
      return;
    }
    if (nextExpiration <= now()) {
      refuse("expired_authorization");
      return;
    }

    lastAuthorization = authorization;
    const changed = nextToken !== token;
    token = nextToken;
    expiresAt = nextExpiration;
    if (changed) {
      let firstError: unknown;
      let failed = false;
      for (const listener of listeners) {
        try {
          listener(token);
        } catch (error) {
          if (!failed) firstError = error;
          failed = true;
        }
      }
      if (failed) {
        refuse("listener_failed", firstError);
        return;
      }
    }
    scheduleRenewal();
  };

  scheduleRenewal();

  return {
    requiresDetachedDispatchScope: authorizeBeforeDispatch !== undefined,
    current() {
      if (stopped) throw new Error(`${BEARER_REFUSED_PREFIX}stopped`);
      if (refusal) {
        throw refusalCause === undefined
          ? new Error(`${BEARER_REFUSED_PREFIX}${refusal}`)
          : new Error(`${BEARER_REFUSED_PREFIX}${refusal}`, { cause: refusalCause });
      }
      if (expiresAt <= now()) throw new Error(`${BEARER_REFUSED_PREFIX}expired`);
      return token;
    },
    async authorizeForDispatch(scope) {
      const errorForRefusal = () => refusalCause === undefined
        ? new Error(`${BEARER_REFUSED_PREFIX}${refusal ?? "stopped"}`)
        : new Error(`${BEARER_REFUSED_PREFIX}${refusal}`, { cause: refusalCause });
      const authorizeLastCredential = async () => {
        if (!authorizeBeforeDispatch) return;
        if (!scope) throw new Error("Detached Suite dispatch scope is required.");
        try {
          await authorizeBeforeDispatch(lastAuthorization, scope);
        } catch (error) {
          throw new Error(errorForRefusal().message, { cause: error });
        }
      };
      const throwIfUnavailable = async () => {
        if (stopped) throw errorForRefusal();
        if (refusal) {
          if (codeOf(refusalCause) === "SESSION_REVOKED") {
            await authorizeLastCredential();
          }
          throw errorForRefusal();
        }
      };
      if (stopped) throw errorForRefusal();
      if (refusal) {
        if (codeOf(refusalCause) === "SESSION_REVOKED") {
          await authorizeLastCredential();
        }
        throw errorForRefusal();
      }

      let authorization: string;
      try {
        authorization = await getAuthorization();
      } catch (error) {
        await throwIfUnavailable();
        refuse(refusalOf(error) ?? "dispatch_authorization_failed", error);
        if (timer) clearTimeout(timer);
        timer = undefined;
        if (codeOf(error) === "SESSION_REVOKED") {
          await authorizeLastCredential();
        }
        throw errorForRefusal();
      }
      await throwIfUnavailable();
      if (authorizeBeforeDispatch) {
        if (!scope) throw new Error("Detached Suite dispatch scope is required.");
        try {
          await authorizeBeforeDispatch(authorization, scope);
        } catch (error) {
          await throwIfUnavailable();
          throw error;
        }
        await throwIfUnavailable();
      }

      let nextToken: string;
      let nextExpiration: number;
      try {
        nextToken = tokenFromAuthorization(authorization);
        nextExpiration = expirationOf(nextToken);
      } catch (error) {
        refuse("invalid_authorization", error);
        if (timer) clearTimeout(timer);
        timer = undefined;
        throw errorForRefusal();
      }
      if (nextExpiration <= now()) {
        refuse("expired_authorization");
        if (timer) clearTimeout(timer);
        timer = undefined;
        throw errorForRefusal();
      }

      lastAuthorization = authorization;
      const changed = nextToken !== token;
      token = nextToken;
      expiresAt = nextExpiration;
      if (changed) {
        let firstError: unknown;
        let failed = false;
        for (const listener of listeners) {
          try {
            listener(token);
          } catch (error) {
            if (!failed) firstError = error;
            failed = true;
          }
        }
        if (failed) {
          refuse("listener_failed", firstError);
          if (timer) clearTimeout(timer);
          timer = undefined;
          throw errorForRefusal();
        }
      }
      scheduleRenewal();
      return token;
    },
    last() {
      return token;
    },
    onRenew(listener) {
      if (!stopped) listeners.add(listener);
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      listeners.clear();
    },
  };
}

export async function prepareEvalRunBearer(
  c: Context,
  projectId: string,
  originalBearer: string,
  options: {
    includeNativeApiKey?: boolean;
    includeDetachedRunOrigin?: boolean;
    retryWhenSessionListUnavailable?: boolean;
  } = {},
): Promise<RunBearer> {
  const getAuthorization = await prepareBackgroundRequestAuthorization(c, projectId, {
    includeNativeApiKey: options.includeNativeApiKey,
    includeDetachedRunOrigin: options.includeDetachedRunOrigin,
    retryWhenSessionListUnavailable: options.retryWhenSessionListUnavailable,
  });
  if (!getAuthorization) {
    const method = c.get("authMethod");
    if (HOSTED_MODE && !c.get("guestId") && (method === "authkit_jwt" || isOrgBoundCredential(method))) {
      throw new Error("A project-scoped background credential is unavailable.");
    }
    return originalBearer;
  }
  return startRequestRunBearer(
    getAuthorization,
    Date.now,
    options.includeDetachedRunOrigin
      ? (authorization, scope) =>
          authorizeDetachedSuiteRunDispatch(authorization, scope)
      : undefined,
    options.retryWhenSessionListUnavailable
      ? `Bearer ${originalBearer}`
      : undefined,
  );
}
