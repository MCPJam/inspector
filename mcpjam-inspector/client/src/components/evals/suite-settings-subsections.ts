import { type UserValueStage } from "@mcpjam/sdk/contract";
import {
  EVAL_SUITE_SETTINGS_MANIFEST,
  type EvalSuiteSettingKey,
} from "@/shared/eval-suite-settings-manifest";
import type { SuiteSettingsGroupId } from "./suite-settings-groups";
import { NESTED_SETTING_KEYS } from "./suite-settings-groups";

export type SuiteSettingsSubsectionTarget =
  | { type: "row"; key: EvalSuiteSettingKey }
  | { type: "stage"; stage: UserValueStage }
  | { type: "passOrFailChecks" };

export type SuiteSettingsSubsection = {
  id: string;
  label: string;
  target: SuiteSettingsSubsectionTarget;
};

function manifestLabel(key: EvalSuiteSettingKey): string {
  const row = EVAL_SUITE_SETTINGS_MANIFEST.find((entry) => entry.key === key);
  if (!row) throw new Error(`no manifest row for ${key}`);
  return row.label;
}

export function getSubsectionsForGroup(
  groupId: SuiteSettingsGroupId,
  options: {
    isVerdictPolicyV2: boolean;
    showComputerEnvironment: boolean;
    showSchedule: boolean;
  },
): readonly SuiteSettingsSubsection[] {
  switch (groupId) {
    case "grading": {
      // One rail entry per row, in the order the rows render. The rail read
      // "Quality gate, Assertions" while the page held the criterion, the
      // count, the gate and the evaluators — so three of the four things on
      // the page had no jump link and the one link that existed named the
      // wrong one of them.
      return [
        {
          id: "policy",
          label: manifestLabel("policy"),
          target: { type: "row", key: "policy" },
        },
        {
          id: "iterations",
          label: manifestLabel("iterations"),
          target: { type: "row", key: "iterations" },
        },
        {
          id: "qualityGate",
          label: manifestLabel("qualityGate"),
          target: { type: "row", key: "qualityGate" },
        },
        {
          id: "checks",
          // Keep the jump link aligned with the section heading.
          label: manifestLabel("checks"),
          target: { type: "passOrFailChecks" },
        },
        {
          id: "grading",
          label: manifestLabel("grading"),
          target: { type: "row", key: "grading" },
        },
      ];
    }
    case "setup":
      return [
        {
          id: "scripts",
          label: manifestLabel("scripts"),
          target: { type: "row", key: "scripts" },
        },
      ];
    case "runs": {
      const subs: SuiteSettingsSubsection[] = [];
      subs.push({
        id: "environments",
        label: manifestLabel("environments"),
        target: { type: "row", key: "environments" },
      });
      if (options.showComputerEnvironment) {
        subs.push({
          id: "computerEnvironment",
          label: manifestLabel("computerEnvironment"),
          target: { type: "row", key: "computerEnvironment" },
        });
      }
      return subs;
    }
    case "limits": {
      // One rail entry per row, in the same nesting order the rows render:
      // turn inside tool call inside iteration inside run, then the retry
      // count and the case limit. Unconditional — every suite has budgets,
      // because a suite that authors none still runs under the platform
      // defaults.
      return [
        {
          id: "turnTimeoutMs",
          label: manifestLabel("turnTimeoutMs"),
          target: { type: "row", key: "turnTimeoutMs" },
        },
        {
          id: "toolCallTimeoutMs",
          label: manifestLabel("toolCallTimeoutMs"),
          target: { type: "row", key: "toolCallTimeoutMs" },
        },
        {
          id: "iterationTimeoutMs",
          label: manifestLabel("iterationTimeoutMs"),
          target: { type: "row", key: "iterationTimeoutMs" },
        },
        {
          id: "runTimeoutMs",
          label: manifestLabel("runTimeoutMs"),
          target: { type: "row", key: "runTimeoutMs" },
        },
        {
          id: "turnRetries",
          label: manifestLabel("turnRetries"),
          target: { type: "row", key: "turnRetries" },
        },
        {
          id: "maxConcurrentCases",
          label: manifestLabel("maxConcurrentCases"),
          target: { type: "row", key: "maxConcurrentCases" },
        },
      ];
    }
    case "triggers": {
      const subs: SuiteSettingsSubsection[] = [];
      if (options.showSchedule) {
        subs.push({
          id: "schedule",
          label: manifestLabel("schedule"),
          target: { type: "row", key: "schedule" },
        });
      }
      subs.push({
        id: "githubChecks",
        label: manifestLabel("githubChecks"),
        target: { type: "row", key: "githubChecks" },
      });
      return subs;
    }
    default:
      return [];
  }
}

export function subsectionForSettingKey(
  key: EvalSuiteSettingKey,
  groupId: SuiteSettingsGroupId,
  options: Parameters<typeof getSubsectionsForGroup>[1],
): SuiteSettingsSubsection | undefined {
  const subsections = getSubsectionsForGroup(groupId, options);
  for (const [rowKey, nested] of Object.entries(NESTED_SETTING_KEYS)) {
    if ((nested as readonly string[]).includes(key)) {
      const parent = subsections.find(
        (sub) => sub.target.type === "row" && sub.target.key === rowKey,
      );
      if (parent) return parent;
    }
  }
  if (
    groupId === "grading" &&
    (key === "passOrFail" || key === "checks" || key === "matchOptions")
  ) {
    return subsections.find((sub) => sub.target.type === "passOrFailChecks");
  }
  if (
    groupId === "grading" &&
    (key === "judge" ||
      key === "judgeRubric" ||
      key === "judgeGroundedness" ||
      key === "judgeRubricChecks")
  ) {
    return subsections.find((sub) => sub.id === "checks");
  }
  // No special case for `validity` or the gate conditions: they are in
  // `NESTED_SETTING_KEYS` under exactly one row each, so the loop above routes
  // them. The hand-written `validity` → `policy` line that used to sit here was
  // a second declaration of the same fact, and it was the one that stayed right
  // while the partition moved.
  return subsections.find(
    (sub) => sub.target.type === "row" && sub.target.key === key,
  );
}

/** Scroll anchor for the right-rail subsection nav. */
export function subsectionScrollTarget(
  subsection: SuiteSettingsSubsection,
): string {
  if (subsection.target.type === "stage") {
    return `[data-stage-group="${subsection.target.stage}"]`;
  }
  if (subsection.target.type === "passOrFailChecks") {
    return `[data-setting-key="checks"]`;
  }
  return `[data-subsection-id="${subsection.id}"]`;
}

/** Which subsection owns the scroll position — last anchor at/above the line. */
export function pickActiveSubsectionFromScroll(
  root: HTMLElement,
  subsections: readonly SuiteSettingsSubsection[],
): string | undefined {
  const anchors = subsections
    .map((subsection) => ({
      id: subsection.id,
      element: root.querySelector(subsectionScrollTarget(subsection)),
    }))
    .filter(
      (entry): entry is { id: string; element: Element } =>
        entry.element != null,
    );
  if (anchors.length === 0) return undefined;
  const rootTop = root.getBoundingClientRect().top;
  const activationY = root.scrollTop + root.clientHeight * 0.12;
  let activeId = anchors[0].id;
  for (const { id, element } of anchors) {
    const top = element.getBoundingClientRect().top - rootTop + root.scrollTop;
    if (top <= activationY + 1) activeId = id;
  }
  return activeId;
}
