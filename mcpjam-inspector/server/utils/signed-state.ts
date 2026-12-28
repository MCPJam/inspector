/**
 * A small signed value that travels through a browser: a sign-in's OAuth
 * `state`, or a link in a chat message. Anyone can read it, nobody can change
 * it. The caller checks the fields, the expiry included.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

function hmac(body: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(body).digest();
}

export function signState(payload: object, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  return `${body}.${hmac(body, secret).toString("base64url")}`;
}

/** The signed fields, or `null` for anything this secret did not sign. */
export function readSignedState(
  token: string,
  secret: string,
): Record<string, unknown> | null {
  const separator = token.lastIndexOf(".");
  if (separator <= 0) return null;
  const body = token.slice(0, separator);
  const provided = Buffer.from(token.slice(separator + 1), "base64url");
  const expected = hmac(body, secret);
  if (
    provided.length !== expected.length ||
    !timingSafeEqual(provided, expected)
  ) {
    return null;
  }
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    );
    return payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
