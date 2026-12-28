/**
 * A runtime conformance run whose harness never came up has tested nothing:
 * no scenario ran, so no assertion passed or failed. CI's runtime legs run
 * such a leg once more (`local-harness-conformance.yml`), and its evidence
 * records the retry. Every other failure fails the leg on its first run.
 *
 * Only these errors count, and only when they are the whole outcome of the
 * step that starts the harness:
 *
 *  - OpenCode's SDK stopped waiting for `opencode serve` to start listening.
 *  - The supervised bridge was still running but never listened on loopback.
 *    A bridge that exited, or one that listened anywhere else, is a real
 *    failure and does not match.
 */

/** The exit code of a run whose harness never started: sysexits' EX_TEMPFAIL. */
export const START_FAILURE_EXIT_CODE = 75;

const START_FAILURES: readonly RegExp[] = [
  /^Timeout waiting for server to start after \d+ms$/,
  /^the harness bridge never started listening on [^\n]*\(bridge: was still running when the session was stopped/,
];

/** Thrown when a run stops because its harness never started. */
export class HarnessStartFailure extends Error {
  constructor(readonly reason: string) {
    super(
      `the harness never started, so no conformance assertion ran: ${reason}`,
    );
    this.name = "HarnessStartFailure";
  }
}

/**
 * The message of a thrown error or a stream error part. A bridge sends its
 * errors serialised as `{ name, message, stack }`, not as `Error` instances.
 */
export function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message === "string") return message;
  return JSON.stringify(error) ?? String(error);
}

/** The message in `error` or its `cause` chain that says the harness never came up. */
export function startFailureReason(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current);
    const message = errorMessageOf(current);
    if (START_FAILURES.some((pattern) => pattern.test(message))) return message;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Rethrows `error`, as a `HarnessStartFailure` when it says the harness never came up. */
export function rethrowAsStartFailure(error: unknown): never {
  const reason = startFailureReason(error);
  throw reason === undefined ? error : new HarnessStartFailure(reason);
}

/**
 * The start failure that is the whole outcome of a harness's first turn: no
 * text, no tool call, and every error a start failure. Anything else the turn
 * did means the harness ran, so the run's assertions decide it.
 */
export function firstTurnStartFailure(turn: {
  text: string;
  tools: readonly string[];
  errors: readonly string[];
}): string | undefined {
  if (
    turn.text.trim() !== "" ||
    turn.tools.length > 0 ||
    turn.errors.length === 0
  )
    return undefined;
  const reasons = turn.errors.map(startFailureReason);
  return reasons.every((reason) => reason !== undefined)
    ? reasons[0]
    : undefined;
}

/** The exit code a failed run ends with. */
export function failedRunExitCode(error: unknown): number {
  return error instanceof HarnessStartFailure ? START_FAILURE_EXIT_CODE : 1;
}
