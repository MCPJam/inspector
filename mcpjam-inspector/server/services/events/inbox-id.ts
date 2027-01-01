import { createHmac, randomBytes } from "node:crypto";

const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const INBOX_ID_LENGTH = 26;
/** What the inbox Worker accepts as an inbox or slot id. */
const INBOX_ID = /^[a-z2-7]{26}$/;

function base32(bytes: Uint8Array): string {
  let output = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(buffer << (5 - bits)) & 31];
  return output;
}

export function randomInboxId(): string {
  return base32(randomBytes(16));
}

export function isInboxId(value: string): boolean {
  return INBOX_ID.test(value);
}

/** What a relayed inbox is for: a live feed, or one conformance run. */
export type RelayScope = "feed" | "run";

/**
 * The inbox one signed-in person gets for one session of their local app.
 *
 * The Worker has no idea who owns an inbox, so the id is the whole boundary:
 * it is keyed on the verified user, and a caller never names one. Without the
 * key nobody can compute another person's.
 */
export function relayInboxId(
  owner: {
    scope: RelayScope;
    userId: string;
    projectId: string;
    sessionId: string;
  },
  key: string,
): string {
  const { scope, userId, projectId, sessionId } = owner;
  const mac = createHmac("sha256", key)
    // JSON keeps the parts apart whatever characters they hold.
    .update(
      JSON.stringify([
        "mcpjam-events-relay:v1",
        scope,
        userId,
        projectId,
        sessionId,
      ]),
    )
    .digest();
  return base32(mac).slice(0, INBOX_ID_LENGTH);
}
