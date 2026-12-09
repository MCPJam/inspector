const refusalCodes = new Set([
  "custom_judge_cap_reached",
  "spend_cap_exceeded",
  "spend_budget_reached",
  "score_lookup_failed",
]);

export function readCustomJudgeRetryRefusal(metadata: unknown) {
  if (!metadata || typeof metadata !== "object") return undefined;
  if (!("customJudgesRetryRefusal" in metadata)) return undefined;
  const refusal = metadata.customJudgesRetryRefusal;
  if (
    !refusal ||
    typeof refusal !== "object" ||
    !("code" in refusal) ||
    typeof refusal.code !== "string" ||
    !refusalCodes.has(refusal.code) ||
    !("judgeIds" in refusal) ||
    !Array.isArray(refusal.judgeIds) ||
    !refusal.judgeIds.length ||
    !refusal.judgeIds.every((id) => typeof id === "string")
  ) {
    return undefined;
  }
  return {
    code: refusal.code,
    judgeIds: new Set<string>(refusal.judgeIds),
    priorVerdict: "priorVerdict" in refusal ? refusal.priorVerdict : undefined,
  };
}
