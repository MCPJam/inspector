import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { useSwarmClock } from "@/components/swarms/use-swarm-clock";
import "./chat-motion.css";
import "./reasoning-part.css";

export type ReasoningBlockState = "streaming" | "done";

export interface ReasoningBlockProps {
  text: string;
  state: ReasoningBlockState;
  /** When thinking began, in epoch ms. Drives the live seconds count. */
  startedAt?: number;
  /** How long thinking took, once done. */
  durationMs?: number;
  defaultOpen?: boolean;
  className?: string;
}

export interface ReasoningStep {
  title?: string;
  body: string;
}

const HEADING = /^\*\*([^*\n]+)\*\*[ \t]*(?:\n|$)/;
const ROW_STAGGER_MS = 50;

/**
 * Splits reasoning into steps at blank lines. A paragraph that opens with a
 * line that is all bold, the way OpenAI and Anthropic summaries title each thought,
 * becomes that step's title.
 */
export function splitReasoningSteps(text: string): ReasoningStep[] {
  return text
    .split(/\n\s*\n/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const match = chunk.match(HEADING);
      if (!match) return { body: chunk };
      return { title: match[1], body: chunk.slice(match[0].length).trim() };
    });
}

export function thoughtLabel(seconds: number | undefined) {
  if (seconds === undefined) return "Thought";
  return seconds < 1 ? "Thought for a moment" : `Thought for ${seconds}s`;
}

/** A breathing brand dot and a shimmering "Thinking", with seconds if known. */
export function ThinkingLabel({ seconds }: { seconds?: number }) {
  return (
    <>
      <span
        className="chat-breathe h-1.5 w-1.5 rounded-full bg-primary"
        aria-hidden
      />
      <span className="reasoning-shimmer-text chat-shimmer-brand tabular-nums">
        Thinking{seconds !== undefined && ` ${seconds}s`}
      </span>
    </>
  );
}

function LiveStep({ step }: { step: ReasoningStep | undefined }) {
  if (!step) return null;
  return (
    <p
      key={step.title ?? step.body.slice(0, 24)}
      className="chat-text-swap line-clamp-2 text-xs leading-relaxed text-muted-foreground"
    >
      {step.title ? (
        <span className="font-medium text-foreground/80">{step.title}</span>
      ) : (
        step.body
      )}
    </p>
  );
}

function StepList({ steps }: { steps: ReasoningStep[] }) {
  return (
    <ol className="relative ml-1.5 flex flex-col gap-3 border-l border-border/60 py-1 pl-4">
      {steps.map((step, index) => (
        <li
          key={index}
          className="chat-row-enter relative text-xs leading-relaxed"
          style={{ animationDelay: `${index * ROW_STAGGER_MS}ms` }}
        >
          <span
            className="absolute -left-[1.3rem] top-1.5 h-1.5 w-1.5 rounded-full bg-primary/70"
            aria-hidden
          />
          {step.title && (
            <p className="font-medium text-foreground">{step.title}</p>
          )}
          {step.body && (
            <p className="whitespace-pre-wrap text-muted-foreground">
              {step.body}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}

/**
 * The thinking part of an assistant reply. While the model thinks, a
 * shimmering label counts the seconds and the latest step shows underneath.
 * Once done it folds to "Thought for Ns"; opening it lists every step.
 */
export function ReasoningBlock({
  text,
  state,
  startedAt,
  durationMs,
  defaultOpen = false,
  className,
}: ReasoningBlockProps) {
  const [open, setOpen] = useState(defaultOpen);
  const streaming = state === "streaming";
  const now = useSwarmClock(streaming ? Number.POSITIVE_INFINITY : 0);
  const elapsed =
    startedAt === undefined
      ? 0
      : Math.max(0, Math.floor((now - startedAt) / 1000));
  const steps = splitReasoningSteps(text);
  const seconds =
    durationMs !== undefined
      ? Math.round(durationMs / 1000)
      : startedAt !== undefined
        ? elapsed
        : undefined;
  const expanded = !streaming && open;

  return (
    <div data-slot="reasoning-block" className={cn("text-sm", className)}>
      <button
        type="button"
        disabled={streaming || steps.length === 0}
        aria-expanded={streaming ? undefined : expanded}
        onClick={() => setOpen((value) => !value)}
        className="group inline-flex items-center gap-1.5 rounded-md py-0.5 text-muted-foreground transition-colors enabled:hover:text-foreground disabled:cursor-default"
      >
        {streaming ? (
          <ThinkingLabel
            seconds={startedAt === undefined ? undefined : elapsed}
          />
        ) : (
          <span key="done" className="chat-text-swap">
            {thoughtLabel(seconds)}
          </span>
        )}
        {!streaming && steps.length > 0 && (
          <ChevronDown
            className={cn(
              "h-3.5 w-3.5 transition-transform duration-200 motion-reduce:transition-none",
              !expanded && "-rotate-90",
            )}
            aria-hidden
          />
        )}
      </button>
      <div
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none",
          streaming ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
        aria-live="polite"
      >
        <div className="min-h-0 overflow-hidden">
          <div className="pt-1">
            <LiveStep step={streaming ? steps.at(-1) : undefined} />
          </div>
        </div>
      </div>
      <div
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
          expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          {expanded && (
            <div className="pt-2">
              <StepList steps={steps} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
