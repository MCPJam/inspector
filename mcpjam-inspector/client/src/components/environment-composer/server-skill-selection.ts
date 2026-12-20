import type {
  EvalServerSkillSelection,
  ProjectEnvironmentServerSkillSelection,
} from "@/hooks/useProjectEnvironments";

export function sameEvalServerSkillSelection(
  a?: EvalServerSkillSelection | null,
  b?: EvalServerSkillSelection | null,
): boolean {
  return (a?.length ?? 0) === (b?.length ?? 0) &&
    (a ?? []).every((pin, index) =>
      pin.selectionId === b?.[index]?.selectionId && pin.versionId === b[index]?.versionId);
}
/**
 * Two MCP-server skill selections are the same when their picks and pins match
 * in order, as the backend fingerprints them.
 */
export function sameServerSkillSelection(
  a: ProjectEnvironmentServerSkillSelection | null | undefined,
  b: ProjectEnvironmentServerSkillSelection | null | undefined,
): boolean {
  const key = (selection: typeof a) =>
    JSON.stringify(
      selection
        ? [
            selection.serverSkillIds,
            (selection.versionPins ?? []).map((pin) => [
              pin.serverSkillId,
              pin.versionId,
            ]),
          ]
        : null,
    );
  return key(a) === key(b);
}
