/**
 * Live or Frozen in Set up run, behind `eval-recorded-cases` (KES-1125). A
 * frozen run replays each prompt's recorded tool calls with no model. Live is
 * today's run, so choosing it sends nothing new.
 */
import { Label } from "@mcpjam/design-system/label";
import { RadioGroup, RadioGroupItem } from "@mcpjam/design-system/radio-group";
import { useEvalRecordedCasesEnabled } from "@/hooks/use-decision-recording";
import { promptTurnsToSteps, type TestStep } from "@/shared/steps";
import type { EvalCase } from "../evals/types";

export type RunMode = "live" | "frozen";

type FrozenRefusal = "agent" | "nothing";

/** Why the runner would refuse to run this case frozen, or null. */
export function frozenRefusal(
  testCase: Pick<EvalCase, "steps" | "promptTurns">,
): FrozenRefusal | null {
  const steps: TestStep[] =
    testCase.steps ?? promptTurnsToSteps(testCase.promptTurns ?? []);
  if (steps.some((step) => step.kind === "agent")) return "agent";
  const replays = steps.some(
    (step) =>
      step.kind === "toolCall" ||
      (step.kind === "prompt" && (step.recordedToolCalls?.length ?? 0) > 0),
  );
  return replays ? null : "nothing";
}

/**
 * Why Frozen can't be picked for these cases, or a note on the ones a frozen
 * run will refuse when the rest can run.
 */
export function frozenAvailability(
  cases: readonly Pick<EvalCase, "steps" | "promptTurns">[],
): { blocked: string | null; note: string | null } {
  const refusals = cases.map(frozenRefusal);
  const refused = refusals.filter((refusal) => refusal !== null);
  if (cases.length > 0 && refused.length === cases.length) {
    const blocked = refused.every((refusal) => refusal === "agent")
      ? "Agent steps need the model, so they can't be replayed."
      : refused.every((refusal) => refusal === "nothing")
        ? cases.length === 1
          ? "Add a tool call step or record a run with tool calls to use Frozen."
          : "Frozen needs a tool call step or recorded calls in at least one case."
        : "These cases have Agent steps or lack tool calls to replay.";
    return { blocked, note: null };
  }
  return {
    blocked: null,
    note: refused.length
      ? `${refused.length} of ${cases.length} cases won't replay, because of an agent step or no recorded tool calls.`
      : null,
  };
}

const OPTIONS: Array<{ value: RunMode; label: string; detail: string }> = [
  {
    value: "live",
    label: "Live",
    detail: "Runs the model using the case's prompts, saved replies, and approval rules.",
  },
  {
    value: "frozen",
    label: "Frozen",
    detail:
      "Runs recorded calls and tool call steps without the model. Skips checks on the model's reply.",
  },
];

export function RunModeControl({
  cases,
  value,
  onChange,
  disabled = false,
}: {
  cases: readonly Pick<EvalCase, "steps" | "promptTurns">[];
  value: RunMode;
  onChange: (mode: RunMode) => void;
  disabled?: boolean;
}) {
  const enabled = useEvalRecordedCasesEnabled();
  if (!enabled) return null;
  const { blocked, note } = frozenAvailability(cases);
  return (
    <section data-testid="run-mode-control">
      <h3 className="mb-3 text-sm font-semibold">Run mode</h3>
      <RadioGroup
        aria-label="Run mode"
        value={value}
        onValueChange={(next) => onChange(next as RunMode)}
        disabled={disabled}
        className="grid gap-2"
      >
        {OPTIONS.map((option) => {
          const id = `run-mode-${option.value}`;
          const off = option.value === "frozen" && blocked !== null;
          return (
            <Label
              key={option.value}
              htmlFor={id}
              className="flex cursor-pointer items-start gap-2 rounded-lg border border-border p-3 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-accent has-[:disabled]:cursor-not-allowed"
            >
              <RadioGroupItem id={id} value={option.value} disabled={off} />
              <span className="min-w-0 space-y-1">
                <span className="block text-sm">{option.label}</span>
                <span className="block text-xs font-normal text-muted-foreground">
                  {off ? blocked : option.detail}
                </span>
              </span>
            </Label>
          );
        })}
      </RadioGroup>
      {note && value === "frozen" ? (
        <p className="mt-2 text-xs text-muted-foreground">{note}</p>
      ) : null}
    </section>
  );
}
