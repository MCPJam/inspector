import type { AuthChallengeSignal } from "@mcpjam/sdk";

/**
 * The sign-in challenge behind a result the chat sign-in handler wrote in
 * place of the server's answer. Keyed by that result object, which the trace
 * wrappers receive unchanged, so the span can record the challenge without
 * putting it in `_meta`, where the model would see it.
 */
const replaced = new WeakMap<object, AuthChallengeSignal>();

export function rememberReplacedAuthChallenge<T extends object>(
  result: T,
  signal: AuthChallengeSignal,
): T {
  replaced.set(result, signal);
  return result;
}

export function replacedAuthChallengeOf(
  result: unknown,
): AuthChallengeSignal | undefined {
  return result !== null && typeof result === "object"
    ? replaced.get(result)
    : undefined;
}
