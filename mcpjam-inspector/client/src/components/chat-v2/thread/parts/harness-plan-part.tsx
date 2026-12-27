import { useState } from "react";
import { Check, ChevronDown, CircleDashed, CircleDot } from "lucide-react";
import { cn } from "@/lib/chat-utils";
import type {
  HarnessPlanInfo,
  HarnessPlanStepStatus,
} from "@/shared/harness-session";
import { Reveal } from "./tool-call-group";
import "./chat-motion.css";
import "./reasoning-part.css";

// The ring with a travelling arc is adapted from Beautiful UI's Task Plan
// (https://www.beautifului.dev, MIT License, Copyright (c) 2026 Shane Levine).
function WorkingRing() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      strokeWidth="2"
      className="size-3.5 animate-spin motion-reduce:animate-none"
      role="img"
      aria-label="In progress"
    >
      <circle cx="8" cy="8" r="6.5" className="stroke-border" />
      <circle
        cx="8"
        cy="8"
        r="6.5"
        pathLength="100"
        strokeDasharray="28 72"
        strokeLinecap="round"
        className="stroke-primary"
      />
    </svg>
  );
}

function StepMark({
  status,
  live,
}: {
  status: HarnessPlanStepStatus;
  live: boolean;
}) {
  if (status === "completed") {
    return (
      <Check
        className="chat-status-pop size-3.5 text-success"
        aria-label="Done"
      />
    );
  }
  if (status === "inProgress") {
    // A plan the turn left mid-step is not still working, so it gets no ring.
    return live ? (
      <WorkingRing />
    ) : (
      <CircleDot
        className="size-3.5 text-foreground"
        aria-label="In progress"
      />
    );
  }
  return (
    <CircleDashed
      className="size-3.5 text-muted-foreground"
      aria-label="To do"
    />
  );
}

/**
 * The agent's own plan for the turn, as a checklist (Codex's `update_plan`).
 * The part is replaced in place on every update, so this always shows the
 * latest plan where it first appeared in the reply. While the turn runs, the
 * current step moves; a finished plan folds to one line.
 */
export function HarnessPlanPart({
  plan,
  live = false,
}: {
  plan: HarnessPlanInfo;
  /** The turn that owns this plan is still running. */
  live?: boolean;
}) {
  // Unset until the reader folds or opens the card; then their choice holds.
  const [chosenOpen, setChosenOpen] = useState<boolean>();
  if (plan.steps.length === 0) return null;
  const done = plan.steps.filter((step) => step.status === "completed").length;
  const open = chosenOpen ?? done < plan.steps.length;
  return (
    <div
      className="rounded-xl border border-border/60 bg-card text-xs text-card-foreground"
      data-testid="harness-plan"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setChosenOpen(!open)}
        className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left"
      >
        <span className="font-medium text-foreground">Plan</span>
        <span
          key={done}
          className="chat-text-swap tabular-nums text-foreground/75"
        >
          {done} of {plan.steps.length} done
        </span>
        <ChevronDown
          className={cn(
            "ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
            open && "rotate-180",
          )}
          aria-hidden
        />
      </button>
      <Reveal open={open}>
        <div className="px-3 pb-2.5">
          {plan.explanation && (
            <p className="mb-2 text-foreground/75">{plan.explanation}</p>
          )}
          <ol className="space-y-1.5">
            {plan.steps.map((step, index) => (
              <li
                key={`${index}-${step.step}`}
                className="flex items-start gap-2 leading-4"
                data-status={step.status}
              >
                <span className="mt-px inline-flex shrink-0">
                  <StepMark status={step.status} live={live} />
                </span>
                <span
                  className={cn(
                    "min-w-0",
                    step.status === "inProgress"
                      ? "text-foreground"
                      : "text-foreground/75",
                    step.status === "inProgress" &&
                      live &&
                      "reasoning-shimmer-text chat-shimmer-brand",
                  )}
                >
                  {step.step}
                </span>
              </li>
            ))}
          </ol>
        </div>
      </Reveal>
    </div>
  );
}
