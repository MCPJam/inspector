import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Whether a service token is the one whose SHA-256 the deployment configured.
 * Compared in constant time: a plain `===` stops at the first difference, and
 * how long that took says where it was.
 */
export function tokenHashMatches(token: string, envName: string): boolean {
  const configured = process.env[envName];
  if (!configured) return false;
  const left = Buffer.from(
    createHash("sha256").update(token).digest("hex"),
    "utf8",
  );
  const right = Buffer.from(configured.trim().toLowerCase(), "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}
