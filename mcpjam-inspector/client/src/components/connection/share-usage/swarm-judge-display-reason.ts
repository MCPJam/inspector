import { parseJudgeReason } from "@/components/shared/session-quality/judge-presentation";

// Completed Swarm grades store the host's findings as a formatted string.
// Match the saved format by its JSON-quoted criterion and credit, so periods
// and escaped quotes in the authored criterion don't split the finding.
const SAVED_FINDING =
  /(?:^|(?<=\)\. ))(?<label>"(?:\\.|[^"\\])*"|Recorded request finding \d+) earned (?<credit>100|[1-9]?\d)% credit \(/g;

export function swarmJudgeDisplayReason(reason: string | undefined) {
  const { noRubric, text } = parseJudgeReason(reason);
  let isSavedFindings = false;
  let keyFinding: { criterion: string; credit: number } | undefined;

  for (const match of text.matchAll(SAVED_FINDING)) {
    if (!isSavedFindings && match.index !== 0) return reason;
    isSavedFindings = true;

    const { label, credit } = match.groups ?? {};
    // Objective-mode placeholders carry no authored criterion to show.
    if (!label?.startsWith('"')) continue;
    const points = Number(credit);
    if (keyFinding && points >= keyFinding.credit) continue;

    let criterion: unknown;
    try {
      criterion = JSON.parse(label);
    } catch {
      continue;
    }
    if (typeof criterion === "string" && criterion.trim()) {
      keyFinding = { criterion, credit: points };
    }
  }

  if (!isSavedFindings) return reason;
  const prefix = noRubric ? "no rubric — " : "";
  if (!keyFinding) return prefix || undefined;

  const status =
    keyFinding.credit === 100
      ? "Met"
      : keyFinding.credit === 0
        ? "Not met"
        : "Partially met";
  return `${prefix}${status} · ${keyFinding.criterion}`;
}
