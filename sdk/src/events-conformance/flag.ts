/**
 * The SDK and CLI side of the Inspector's `conformance-events-enabled` flag.
 *
 * Off (the default): `runEventsConformance` and `mcpjam events conformance`
 * run the original Events checks. On: they run only the rule checks
 * (`events-1` …, see `rule-checks.ts`). The Inspector decides from its own
 * flag and passes `ruleChecks` to the runner, so this variable only answers
 * for a caller that does not say.
 */
export const CONFORMANCE_EVENTS_ENV = "MCPJAM_CONFORMANCE_EVENTS_ENABLED";

type Env = Readonly<Record<string, string | undefined>>;

function processEnv(): Env {
  return typeof process === "undefined" ? {} : process.env;
}

/** `1` or `true` turns it on. Anything else, unset included, leaves it off. */
export function conformanceEventsEnabled(env: Env = processEnv()): boolean {
  const value = env[CONFORMANCE_EVENTS_ENV]?.trim().toLowerCase();
  return value === "1" || value === "true";
}
