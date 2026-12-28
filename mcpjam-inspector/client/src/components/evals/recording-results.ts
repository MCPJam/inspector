/**
 * What an iteration row says about the person's side of its run (KES-1125):
 * where it left its recording, the effort its journey took, and what a frozen
 * run skipped. Each field is optional on the stored row and written by a
 * runner that may be newer or older than this page, so each is checked here.
 *
 * The decisions themselves (every question and approval, in order) are not
 * stored on the row; the trace shows them as spans. The row keeps their counts
 * (`effort`) and the ones the run made off its recording (`offRecording` on
 * each step result).
 */
import {
  iterationEffortSchema,
  type IterationEffort,
} from "@mcpjam/sdk/contract";
import type { OffRecordingMark } from "@/shared/eval-step-replay";
import {
  formatCriterion,
  PREDICATE_KIND_LABELS,
} from "@/shared/predicate-kinds";
import { actionRows, type TestStep } from "@/shared/steps";
import { STEP_COPY } from "../evaluate/case-steps/case-steps-model";
import type { EvalIteration } from "./types";

/** A mark with the editor's step number, when the step is still in the case. */
export type RecordingMark = OffRecordingMark & { step?: number };

/** A check or step a frozen run left out, and why. */
export type FrozenSkip = { label: string; reason: string };

export type IterationRecording = {
  effort?: IterationEffort;
  marks: RecordingMark[];
  /** Set on a frozen run's iterations. */
  frozenSkips?: FrozenSkip[];
};

type Row = Record<string, unknown>;
const rows = (value: unknown): Row[] =>
  Array.isArray(value)
    ? value.filter((row): row is Row => typeof row === "object" && row !== null)
    : [];
const text = (value: unknown) =>
  typeof value === "string" && value ? value : undefined;

function readMark(row: Row, step: number | undefined): RecordingMark | null {
  const reason = text(row.reason);
  if ((row.kind !== "question" && row.kind !== "approval") || !reason)
    return null;
  const server = text(row.server);
  const tool = text(row.tool);
  const message = text(row.message);
  return {
    kind: row.kind,
    reason,
    ...(server && { server }),
    ...(tool && { tool }),
    ...(message && { message }),
    ...(step !== undefined && { step }),
  };
}

/**
 * The editor's numbering: each action step by its ordinal, and each assertion
 * by the step it follows.
 */
function stepNumbers(steps: readonly TestStep[]): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const action of actionRows([...steps]).actions) {
    numbers.set(action.step.id, action.ordinal);
    for (const child of action.checks) numbers.set(child.step.id, action.ordinal);
  }
  return numbers;
}

const kindLabel = (type: string) =>
  (PREDICATE_KIND_LABELS[type as keyof typeof PREDICATE_KIND_LABELS] ?? type).replace(/…$/, "");

function skipLabel(
  step: TestStep | undefined,
  number: number | undefined,
): string {
  if (step?.kind === "assert" && "type" in step.assertion) {
    const check = formatCriterion({ predicate: step.assertion });
    return number === undefined ? check : `${check}, after step ${number}`;
  }
  if (step && step.kind !== "assert") {
    const title = STEP_COPY[step.kind].title;
    return number === undefined ? title : `${title} at step ${number}`;
  }
  return "A step no longer in the case";
}

/** Null when the row carries none of it: a run before KES-1125, or a harness host. */
export function readIterationRecording(
  iteration: Pick<EvalIteration, "effort" | "metadata">,
  steps: readonly TestStep[],
): IterationRecording | null {
  const numbers = stepNumbers(steps);
  const effort = iterationEffortSchema.safeParse(iteration.effort);
  const marks = rows(iteration.metadata?.stepResults).flatMap((result) => {
    const stepId = text(result.stepId);
    const step = stepId ? numbers.get(stepId) : undefined;
    return rows(result.offRecording).flatMap((row) => readMark(row, step) ?? []);
  });
  const frozen = iteration.metadata?.frozenRun;
  const frozenSkips =
    typeof frozen === "object" && frozen !== null
      ? [
          ...rows((frozen as Row).skippedSteps).map((row) => {
            const stepId = text(row.stepId);
            return {
              label: skipLabel(
                steps.find((step) => step.id === stepId),
                stepId ? numbers.get(stepId) : undefined,
              ),
              reason: text(row.reason) ?? "",
            };
          }),
          ...rows((frozen as Row).skippedChecks).map((row) => {
            const type = text(row.type) ?? "";
            return {
              label: `${kindLabel(type)}, after the run`,
              reason: text(row.reason) ?? "",
            };
          }),
        ]
      : undefined;
  if (!effort.success && marks.length === 0 && !frozenSkips?.length) return null;
  return {
    ...(effort.success ? { effort: effort.data } : {}),
    marks,
    ...(frozenSkips?.length ? { frozenSkips } : {}),
  };
}

const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** "2 questions, 1 approval, 3 clicks" for the effort line. */
export function effortCounts(effort: IterationEffort): string {
  return [
    count(effort.questions, "question", "questions"),
    count(effort.approvals, "approval", "approvals"),
    count(effort.clicks, "click", "clicks"),
  ].join(", ");
}

/** Where the run first left its recording, in one line. */
export function markHeadline(mark: RecordingMark): string {
  const where = mark.step === undefined ? "" : ` at step ${mark.step}`;
  return mark.kind === "question"
    ? `Left the recording${where} by declining “${mark.message ?? "a question"}”`
    : `Left the recording${where} by denying ${mark.tool ?? "a tool call"}`;
}
