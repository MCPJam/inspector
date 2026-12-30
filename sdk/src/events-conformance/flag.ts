/**
 * The SDK and CLI side of the Inspector's two Events conformance flags.
 *
 * `conformance-events-enabled`. Off (the default): `runEventsConformance` and
 * `mcpjam events conformance` run the original Events checks. On: they run
 * only the rule checks (`events-1` …, see `rule-checks.ts`).
 *
 * `conformance-events-push-and-shoulds`. Off (the default): two kinds of rule
 * check stay out of a run. The ones that can only read a push stream, because
 * MCPJam's Events have no push delivery, and the ones for a SHOULD rule. The
 * other rule checks are never held back.
 *
 * The Inspector decides from its own flags and passes `ruleChecks` and
 * `pushAndShoulds` to the runner, so these variables only answer for a caller
 * that does not say.
 */
export const CONFORMANCE_EVENTS_ENV = "MCPJAM_CONFORMANCE_EVENTS_ENABLED";
export const CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_ENV =
  "MCPJAM_CONFORMANCE_EVENTS_PUSH_AND_SHOULDS";

type Env = Readonly<Record<string, string | undefined>>;

function processEnv(): Env {
  return typeof process === "undefined" ? {} : process.env;
}

/** `1` or `true` turns a switch on. Anything else, unset included, leaves it off. */
function switchedOn(name: string, env: Env): boolean {
  const value = env[name]?.trim().toLowerCase();
  return value === "1" || value === "true";
}

export function conformanceEventsEnabled(env: Env = processEnv()): boolean {
  return switchedOn(CONFORMANCE_EVENTS_ENV, env);
}

export function conformanceEventsPushAndShouldsEnabled(
  env: Env = processEnv()
): boolean {
  return switchedOn(CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_ENV, env);
}
