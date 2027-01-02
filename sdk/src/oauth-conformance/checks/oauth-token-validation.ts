import {
  drainFrames,
  isEventStream,
  parseSseEvents,
} from "../../mcp-conformance/raw-capture.js";
import { parseBearerChallenges } from "../../oauth/state-machines/shared/challenges.js";
import {
  OAUTH_TOKEN_VALIDATION_CHECK_ID as VALIDATION,
  type NormalizedOAuthConformanceConfig,
  type StepResult,
  type TrackedRequestFn,
} from "../types.js";
import { buildUnauthenticatedMcpRequest } from "./oauth-server-obligations.js";

type Verdict = Pick<
  StepResult,
  "step" | "status" | "skipReason" | "durationMs" | "error"
>;
const REQUEST_ID = 999;
const REJECTION_FORMAT = "oauth_invalid_token";
const MAX_REDIRECTS = 20;

function isProbeReply(
  message: unknown,
  requestId: unknown
): message is { result?: unknown; error?: unknown } {
  return (
    typeof message === "object" &&
    message !== null &&
    "jsonrpc" in message &&
    message.jsonrpc === "2.0" &&
    "id" in message &&
    message.id === requestId
  );
}

function hasProbeResult(
  body: unknown,
  headers: Headers,
  requestId: unknown
): boolean {
  const replies =
    typeof body === "string" && isEventStream(headers.get("content-type") ?? "")
      ? parseSseEvents(body)
          .filter((event) => event.terminated)
          .map((event) => event.json)
      : [body];
  return replies.some(
    (reply) => isProbeReply(reply, requestId) && "result" in reply
  );
}

function probeRedirectUrl(
  url: string,
  status: number,
  headers: Headers
): string | undefined {
  if (status !== 307 && status !== 308) return;
  const location = headers.get("location");
  if (!location || !URL.canParse(location, url)) return;
  const source = new URL(url);
  const target = new URL(location, source);
  if (
    target.origin !== source.origin ||
    target.protocol !== source.protocol ||
    target.username ||
    target.password
  )
    return;
  target.hash = "";
  return target.href;
}

// Streamable HTTP may keep the connection open after replying. Keep the
// original text as evidence, but stop reading as soon as the probe is answered.
export async function readMcpProbeResponse(
  response: Response,
  requestId: unknown
): Promise<string> {
  if (
    !response.body ||
    !isEventStream(response.headers.get("content-type") ?? "")
  ) {
    return response.text();
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  let rest = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text;
      text += value;
      const drained = drainFrames(rest + value);
      rest = drained.rest;
      if (
        drained.frames.some(
          ({ json }) =>
            isProbeReply(json, requestId) &&
            ("result" in json || "error" in json)
        )
      ) {
        await reader.cancel();
        return text;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * MCP Authorization, 2025-06-18 onward: “MCP servers MUST validate access
 * tokens before processing the request, ensuring the access token is issued
 * specifically for the MCP server, and take all necessary steps to ensure no
 * data is returned to unauthorized parties.”
 * 2025-03-26: “Resource servers MUST validate access tokens as described in
 * Section 5.2.” A JSON-RPC result carries processing evidence even on HTTP 401.
 *
 * The refusal format is its own rule, in all four revisions: “Invalid or
 * expired tokens MUST receive a HTTP 401 response.” Any other HTTP answer
 * fails `oauth_invalid_token`, whatever the first verdict is.
 *
 * `recheckAnonymousAccess`: when this request returns a result with no token,
 * audit-106 skips. The probe is still sent and the 401 check is still graded:
 * a signed-in client sends its token on every request, public ones included.
 */
export async function runInvalidTokenChecks(
  config: NormalizedOAuthConformanceConfig,
  trackedRequest: TrackedRequestFn,
  recheckAnonymousAccess = false
): Promise<Verdict[]> {
  const startedAt = Date.now();
  const request = buildUnauthenticatedMcpRequest(config);
  request.headers.Authorization = "Bearer invalid-access-token";
  request.body.id = REQUEST_ID;

  function verdict(
    step: Verdict["step"],
    status: Verdict["status"],
    message?: string,
    skipReason?: Verdict["skipReason"]
  ): Verdict {
    return {
      step,
      status,
      durationMs: Date.now() - startedAt,
      ...(message ? { error: { message } } : {}),
      ...(skipReason ? { skipReason } : {}),
    };
  }

  const notARejection = (message: string) =>
    verdict(REJECTION_FORMAT, "skipped", message, "not-applicable");
  const publicRequest = () =>
    verdict(
      VALIDATION,
      "skipped",
      "This request is available without an access token.",
      "not-applicable"
    );
  let anonymous = false;
  if (recheckAnonymousAccess) {
    try {
      const open = buildUnauthenticatedMcpRequest(config);
      const reply = await trackedRequest(open, {
        readBody: (response) => readMcpProbeResponse(response, open.body.id),
      });
      config.signal?.throwIfAborted();
      anonymous =
        reply.status >= 200 &&
        reply.status < 300 &&
        hasProbeResult(reply.body, new Headers(reply.headers), open.body.id);
    } catch {
      config.signal?.throwIfAborted();
    }
  }
  let response: Awaited<ReturnType<TrackedRequestFn>>;
  let returnedResult = false;
  try {
    const startUrl = new URL(request.url);
    startUrl.hash = "";
    let url = request.url;
    const visited = new Set([startUrl.href]);
    for (;;) {
      response = await trackedRequest(
        { ...request, url },
        {
          redirect: "manual",
          readBody: (response) => readMcpProbeResponse(response, REQUEST_ID),
        }
      );
      const headers = new Headers(response.headers);
      returnedResult = hasProbeResult(response.body, headers, REQUEST_ID);
      const next = returnedResult
        ? undefined
        : probeRedirectUrl(url, response.status, headers);
      if (!next || visited.has(next) || visited.size > MAX_REDIRECTS) break;
      visited.add(next);
      url = next;
    }
  } catch (error) {
    config.signal?.throwIfAborted();
    const detail = error instanceof Error ? error.message : String(error);
    return [
      anonymous
        ? publicRequest()
        : verdict(
            VALIDATION,
            "skipped",
            `The server's response could not be read: ${detail}`,
            "could-not-run"
          ),
      notARejection("No token refusal was available to check."),
    ];
  }

  const { status } = response;
  const headers = new Headers(response.headers);
  const body: unknown = response.body;

  const challenges = parseBearerChallenges(
    headers.get("www-authenticate") ?? undefined
  );
  const challenge = challenges.length > 0;
  const invalidTokenError =
    status >= 400 &&
    status < 500 &&
    (challenges.some(({ error }) => error === "invalid_token") ||
      (typeof body === "object" &&
        body !== null &&
        "error" in body &&
        body.error === "invalid_token"));
  const refused =
    !returnedResult &&
    (status === 401 || (status === 403 && challenge) || invalidTokenError);

  return [
    anonymous
      ? publicRequest()
      : returnedResult
        ? verdict(
            VALIDATION,
            "failed",
            "The server returned a JSON-RPC result for a request with an invalid access token."
          )
        : refused
          ? verdict(VALIDATION, "passed")
          : verdict(
              VALIDATION,
              "skipped",
              "The response did not show whether the server validated the access token.",
              "could-not-run"
            ),
    status === 401
      ? challenge
        ? verdict(REJECTION_FORMAT, "passed")
        : verdict(
            REJECTION_FORMAT,
            "failed",
            "MCP server rejected the invalid token with HTTP 401 but omitted the WWW-Authenticate: Bearer challenge"
          )
      : status >= 300 && status < 400
        ? notARejection(
            "The server redirected the request, so there is no token refusal to check."
          )
        : verdict(
            REJECTION_FORMAT,
            "failed",
            `The server ${refused ? "refused" : "answered"} the invalid access token with HTTP ${status}; expected HTTP 401.`
          ),
  ];
}
