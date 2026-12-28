import type { Context } from "hono";
import { ErrorCode } from "../routes/web/errors.js";

const RATE_LIMIT_HEADERS = [
  "Retry-After",
  "X-RateLimit-Limit",
  "X-RateLimit-Remaining",
  "X-RateLimit-Reset",
  "X-MCPJam-RateLimit-Reason",
] as const;

function exposeRateLimitHeaders(c: Context, names: readonly string[]): void {
  const exposed = c.res.headers.get("Access-Control-Expose-Headers");
  c.header(
    "Access-Control-Expose-Headers",
    [exposed, ...names].filter(Boolean).join(", "),
  );
}

export function rateLimitResponse(
  c: Context,
  {
    message,
    waitMs,
    capacity,
    reason,
  }: {
    message: string;
    waitMs: number;
    capacity: number;
    reason: "org-rate" | "org-concurrency" | "preauth-flood";
  },
): Response {
  exposeRateLimitHeaders(c, RATE_LIMIT_HEADERS);
  return c.json({ code: ErrorCode.RATE_LIMITED, message }, 429, {
    "Retry-After": String(
      Math.max(1, Math.ceil((waitMs + Math.random() * 1000) / 1000)),
    ),
    "X-RateLimit-Limit": String(capacity),
    "X-RateLimit-Remaining": "0",
    "X-RateLimit-Reset": String(Math.max(1, Math.ceil(waitMs / 1000))),
    "X-MCPJam-RateLimit-Reason": reason,
  });
}

export function forwardRateLimitHeaders(c: Context, upstream: Headers): void {
  const forwarded = RATE_LIMIT_HEADERS.filter((name) => {
    const value = upstream.get(name);
    if (value === null) return false;
    c.header(name, value);
    return true;
  });
  if (forwarded.length > 0) exposeRateLimitHeaders(c, forwarded);
}
