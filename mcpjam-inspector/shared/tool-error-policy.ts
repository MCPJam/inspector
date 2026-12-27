import type { CaseAcceptancePolicy } from "@mcpjam/sdk/contract";
import type { CasePredicates } from "./eval-matching";

/**
 * Whether a tool call that returns an error fails an eval case.
 *
 * Stored per case as `advancedConfig.failOnToolError`, which the runner reads
 * and the case editor writes through these two functions. Only an explicit
 * `false` turns it off, so a case nobody has touched keeps failing on tool
 * errors, and turning it back on removes the key rather than storing `true`.
 */

/** True unless the case's `advancedConfig` says `failOnToolError: false`. */
export function failsOnToolError(
  advancedConfig: Record<string, unknown> | undefined,
  policy?: CaseAcceptancePolicy,
): boolean {
  if (policy) return policy.toolExecution.role === "required";
  return advancedConfig?.failOnToolError !== false;
}

function requiredToolCheck(check: CasePredicates["list"][number]) {
  return check.type === "noToolErrors" && check.role !== "advisory";
}

export function ownsToolCheck(checks?: CasePredicates | null): boolean {
  return (
    !!checks && checks.mode !== "inherit" && checks.list.some(requiredToolCheck)
  );
}

/** Only whole-case checks live here. Step checks and suite defaults stay separate. */
export function withToolCheck(
  checks: CasePredicates | null | undefined,
  required: boolean,
): CasePredicates | null | undefined {
  if (!required && !ownsToolCheck(checks)) return checks;
  const list = checks?.mode === "inherit" ? [] : (checks?.list ?? []);
  const others = list.filter((check) => !requiredToolCheck(check));
  if (required) {
    const existing = list.find(requiredToolCheck);
    if (existing && others.length + 1 === list.length) return checks;
    others.push(existing ?? { type: "noToolErrors", role: "required" });
  }
  return {
    mode: checks?.mode === "replace" ? "replace" : "extend",
    list: others,
  };
}

/**
 * `advancedConfig` with the setting applied. An object left with no keys
 * becomes `undefined`, the form the editor already saves for "nothing set".
 */
export function withFailOnToolError(
  advancedConfig: Record<string, unknown> | undefined,
  failOnToolError: boolean,
): Record<string, unknown> | undefined {
  const { failOnToolError: _previous, ...rest } = advancedConfig ?? {};
  const next = failOnToolError ? rest : { ...rest, failOnToolError: false };
  return Object.keys(next).length > 0 ? next : undefined;
}
