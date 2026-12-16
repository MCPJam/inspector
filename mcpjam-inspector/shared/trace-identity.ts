/**
 * The OTLP trace and span ids an exported chat turn carries.
 *
 * Ids are derived, never stored: SHA-256 over the session id and the turn's
 * seed. Every export of a turn, downloaded or pushed, whole or sliced, carries
 * the same ids, so a destination that receives a turn again updates it rather
 * than showing it twice.
 *
 * Unrelated to `TurnTraceIdentityKey` in `chatSessionWriteCore.ts`, which picks
 * the index the writer finds a stored row by.
 *
 * No imports, not even `keys.ts`, so the Inspector can keep an exact copy and
 * derive the ids a turn will export under. Both copies must reproduce the
 * vectors in `tests/convex/fixtures/trace-identity-parity-fixtures.json`.
 */

/**
 * What a turn's ids derive from. `turn` is the row's `turnId`, for a chat row
 * the backend marked on insert (`chatSessionTurnTraces.traceIdentity`), so
 * each run of a turn is its own trace. `position` is the row's `promptIndex`,
 * for every other row: rows saved before the marker existed and eval rows
 * keep the ids destinations already hold.
 */
export type TraceIdSeed =
  | { scheme: 'position'; promptIndex: number }
  | { scheme: 'turn'; turnId: string };

/**
 * The turn's key inside one session's export. It scopes span ids and parent
 * links as well as the trace id, so a local span id every turn reuses (each
 * turn's root "step") names a different span in each turn's trace, and a
 * parent reference resolves only within its own trace.
 */
export function turnTraceKey(seed: TraceIdSeed): string {
  return seed.scheme === 'turn'
    ? `turn:${seed.turnId}`
    : String(seed.promptIndex);
}

/** 16-byte (32 hex) OTLP trace id. */
export async function deriveTraceId(
  chatSessionId: string,
  seed: TraceIdSeed
): Promise<string> {
  return (
    await sha256Hex(`${chatSessionId}:trace:${turnTraceKey(seed)}`)
  ).slice(0, 32);
}

/** 8-byte (16 hex) OTLP span id of the span the turn stored as `localSpanId`. */
export async function deriveSpanId(
  chatSessionId: string,
  seed: TraceIdSeed,
  localSpanId: string
): Promise<string> {
  return (
    await sha256Hex(
      `${chatSessionId}:span:${turnTraceKey(seed)}:${localSpanId}`
    )
  ).slice(0, 16);
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(input)
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}
