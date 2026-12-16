type Role = "required" | "advisory";

export type CaseAcceptancePolicy = {
  goalCompletion: { role: Role };
  toolExecution: { role: Role };
};

/** Hosted launches only. An absent policy keeps the original suite semantics. */
export function resolveCaseAcceptancePolicy(input: {
  defaultAcceptancePolicy?: "expectedOutcome";
  /** Authored case text, not a prompt or an inferred rubric. */
  expectedOutput?: string;
  enabled: boolean;
  autoRun: boolean;
  /** Read before applying the legacy advisory default. */
  suiteRole?: Role | "gating";
  runRole?: "advisory";
  suiteRequiresNoToolErrors: boolean;
  caseRequiresNoToolErrors: boolean;
}): CaseAcceptancePolicy | undefined {
  if (input.defaultAcceptancePolicy !== "expectedOutcome") return undefined;

  const role = input.runRole ?? input.suiteRole;
  const judgeRequired =
    !!input.expectedOutput?.trim() &&
    input.enabled &&
    role !== "advisory" &&
    (input.autoRun || role === "required" || role === "gating");
  const toolsRequired =
    !judgeRequired ||
    input.suiteRequiresNoToolErrors ||
    input.caseRequiresNoToolErrors;

  return {
    goalCompletion: { role: judgeRequired ? "required" : "advisory" },
    toolExecution: { role: toolsRequired ? "required" : "advisory" },
  };
}
