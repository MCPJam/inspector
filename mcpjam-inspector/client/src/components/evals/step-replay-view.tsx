import { useState } from "react";
import {
  ChevronDown,
  CheckCircle2,
  CircleDashed,
  CircleDot,
  Gavel,
  Loader2,
  MessageSquare,
  MousePointerClick,
  MinusCircle,
  Wrench,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  isAssertStep,
  isInteractStep,
  isPromptStep,
  isToolCallStep,
  isWidgetAssertion,
  WIDGET_ASSERTION_LABELS,
  type AssertStep,
  type InteractStep,
  type TestStep,
} from "@/shared/steps";
import { checkRole } from "@/shared/eval-matching";
import {
  formatCriterion,
  INLINE_ASSERT_LABELS,
  PREDICATE_KIND_LABELS,
  type PredicateKind,
} from "@/shared/predicate-kinds";
import type { EvalStepReplay } from "@/shared/eval-step-replay";
import type { StepRunEvidence } from "./step-run-evidence";
import type {
  EvalTraceBrowserInteractionStepView,
  EvalTraceWidgetRenderObservationView,
} from "@/shared/eval-trace";
import type { EvalStepStatus } from "@/shared/eval-stream-events";
import { RenderObservationCard } from "./browser-artifacts-view";
import { EVAL_WARN_BADGE_STRONG_CLASS } from "./constants";
import { ArtifactImage } from "@/components/ui/artifact-image";
import {
  StepPromptEvidence,
  StepToolEvidence,
} from "./step-evidence-content";

/** Settled (or in-flight) iteration verdict shown atop the step list. */
export type StepVerdict = "passed" | "failed" | "pending" | "cancelled";

/**
 * Step-aligned replay: ONE row per authored `TestStep`, in order, mirroring the
 * left-pane step list. Each row shows that step's own recorded artifact + verdict
 * — the visible answer to "everything in the left reflected on the right".
 *
 * Artifacts are bucketed by `authoredStepId` (stamped by the unified step
 * executor, W1). Runs predating that field carry no `authoredStepId`, so their
 * rows render structure-only (no artifacts) rather than mis-attributing — the
 * Trace/App tabs remain the fallback for legacy runs.
 *
 * Deliberately host-frozen: this consumes the recorded screenshots/observations
 * (via {@link RenderObservationCard}), never the live host-aware widget renderer
 * (`WidgetReplay`/`MCPAppsRenderer`), so the replay stays faithful to the host
 * the run actually executed under.
 */

const KIND_META: Record<
  TestStep["kind"],
  { label: string; Icon: LucideIcon; tint: string }
> = {
  prompt: {
    label: "Prompt",
    Icon: MessageSquare,
    tint: "text-sky-600 dark:text-sky-400",
  },
  toolCall: {
    label: "Tool call",
    Icon: Wrench,
    tint: "text-violet-600 dark:text-violet-400",
  },
  interact: {
    label: "Interact",
    Icon: MousePointerClick,
    tint: "text-warning",
  },
  assert: {
    label: "Assertion",
    Icon: Gavel,
    tint: "text-indigo-600 dark:text-indigo-400",
  },
};

type StatusTone = EvalStepStatus | "unknown";

const STATUS_META: Record<
  StatusTone,
  { label: string; Icon: LucideIcon; cls: string }
> = {
  ok: {
    label: "Passed",
    Icon: CheckCircle2,
    cls: "text-success",
  },
  fail: {
    label: "Failed",
    Icon: XCircle,
    cls: "text-destructive",
  },
  running: {
    label: "Running",
    Icon: Loader2,
    cls: "text-muted-foreground animate-spin",
  },
  skipped: {
    label: "Skipped",
    Icon: MinusCircle,
    cls: "text-muted-foreground",
  },
  not_applicable: {
    label: "Not applicable",
    Icon: MinusCircle,
    cls: "text-muted-foreground",
  },
  unknown: { label: "", Icon: CircleDashed, cls: "text-muted-foreground/50" },
};

function statusTone(status: EvalStepStatus | undefined): StatusTone {
  return status ?? "unknown";
}

/** How this mount names its assertions. See `describeAssert`. */
export type StepPresentation = "legacy" | "scorecard";

/**
 * An assertion whose miss the runner records but does not act on.
 *
 * Widget assertions carry no policy field at all, so they are never advisory.
 */
function isAdvisoryAssert(step: TestStep): boolean {
  if (!isAssertStep(step)) return false;
  if (isWidgetAssertion(step.assertion)) return false;
  return checkRole(step.assertion) === "advisory";
}

/** One-line human summary of the step's intent for the row header. */
function stepSummary(step: TestStep, presentation: StepPresentation): string {
  if (isPromptStep(step)) return step.prompt;
  if (isToolCallStep(step)) return `call ${step.toolName}`;
  if (isInteractStep(step)) return describeInteract(step);
  if (isAssertStep(step)) return describeAssert(step, presentation);
  return "";
}

function describeInteract(step: InteractStep): string {
  const a = step.action;
  switch (a.kind) {
    case "click":
      return `click ${describeTarget(a.target)} · ${step.toolName}`;
    case "type":
      return `type "${a.text}" into ${describeTarget(a.target)}`;
    case "key":
      return `key ${a.key}`;
    case "scroll":
      return `scroll ${a.direction}`;
    case "wait":
      return `wait ${a.ms}ms`;
  }
}

function describeTarget(t: {
  testId?: string;
  role?: { role: string; name?: string };
  text?: string;
  css?: string;
}): string {
  if (t.testId) return `#${t.testId}`;
  if (t.role) return `${t.role.role}${t.role.name ? ` "${t.role.name}"` : ""}`;
  if (t.text) return `"${t.text}"`;
  if (t.css) return t.css;
  return "element";
}

/**
 * The row's one-line name.
 *
 * `"legacy"` prints the wire discriminator (`toolCalledAtLeastOnce: get_me`),
 * which is what every Steps tab has shown to date and what the rest of the
 * product stopped saying some time ago — the authoring form, the assertions list
 * and the scorecard all speak `formatCriterion` / `labelForInlineAssert`.
 *
 * `"scorecard"` uses those same helpers, and it says WHERE the assertion runs: a
 * step's `noToolErrors` sees the transcript up to its own position, so it reads
 * "No tool errors so far" while the whole-run one reads "No tool errors". Same
 * predicate, different claim, and the label is the only place a reader learns
 * that.
 *
 * The mode exists because this component is also every `/evals` Steps tab; the
 * default keeps that surface byte-identical.
 */
function describeAssert(
  step: AssertStep,
  presentation: StepPresentation,
): string {
  const a = step.assertion;
  if (isWidgetAssertion(a)) {
    if (presentation === "legacy") return a.kind;
    return WIDGET_ASSERTION_LABELS[a.kind] ?? a.kind;
  }
  if (presentation === "scorecard") {
    const kind = a.type as PredicateKind;
    if (Object.prototype.hasOwnProperty.call(PREDICATE_KIND_LABELS, kind)) {
      return INLINE_ASSERT_LABELS[kind] ?? formatCriterion({ predicate: a });
    }
  }
  // Transcript predicate — `type` plus its most identifying field.
  const p = a as { type: string; toolName?: string };
  return p.toolName ? `${p.type}: ${p.toolName}` : p.type;
}

export function StepReplayView({
  steps,
  renderObservations = [],
  interactionSteps = [],
  stepStatusById,
  verdict = null,
  selectedStepId,
  hoveredStepId,
  onHoverStep,
  onSelectStep,
  className,
  presentation = "legacy",
  stepResults,
  stepEvidenceById,
  stepResultsAuthoritative = false,
  verdictWord,
  inlineInspector = false,
}: {
  steps: TestStep[];
  renderObservations?: EvalTraceWidgetRenderObservationView[];
  interactionSteps?: EvalTraceBrowserInteractionStepView[];
  /** Live/persisted per-step verdict (keyed by `TestStep.id`). */
  stepStatusById?: Map<string, EvalStepStatus>;
  /** Authoritative iteration result; renders the verdict header when present.
   *  (The advisory judge verdict is pinned above the tab row by the caller, so
   *  this header carries only the deterministic pass/fail + check tally.) */
  verdict?: StepVerdict | null;
  selectedStepId?: string | null;
  hoveredStepId?: string | null;
  onHoverStep?: (stepId: string | null) => void;
  onSelectStep?: (stepId: string | null) => void;
  className?: string;
  /** `"legacy"` keeps every existing mount byte-identical. */
  presentation?: StepPresentation;
  /**
   * Per-step verdicts WITH their reasons. `stepStatusById` deliberately drops
   * `reason`, so a failed row is a red mark and nothing else; supplying this
   * is what lets the row say why.
   */
  stepResults?: ReadonlyArray<EvalStepReplay>;
  /** `true` when rows come from persisted metadata.stepResults. */
  stepResultsAuthoritative?: boolean;
  stepEvidenceById?: ReadonlyMap<string, StepRunEvidence>;
  /**
   * The trial's verdict word, as the page already computes it. Supplying it
   * stops this header deriving a SECOND one: it reads raw `iteration.result`
   * while the trial header runs `computeIterationResult`, and the two can
   * disagree on the same screen.
   */
  verdictWord?: string;
  /** Adds the selected prototype's expandable, inline evidence inspector. */
  inlineInspector?: boolean;
}) {
  const [expandedStepId, setExpandedStepId] = useState<string | null>(null);
  const obsByStep = bucketBy(renderObservations);
  const reasonByStep = new Map(
    (stepResults ?? [])
      .filter((row) => row.reason)
      .map((row) => [row.stepId, row.reason as string]),
  );
  const resultByStep = new Map((stepResults ?? []).map((row) => [row.stepId, row]));
  const intsByStep = bucketBy(interactionSteps);

  // Tally the authored assertions and how many passed, derived
  // from the same per-step status the rows below render — so the header and the
  // rows can never disagree.
  //
  // In `"scorecard"` mode advisory assertions are excluded from the tally: an
  // advisory miss does not fail the iteration, so counting it here would report a
  // failure the verdict does not agree with. They are counted separately and
  // named as warnings.
  const assertSteps = steps.filter(isAssertStep);
  const gatingSteps =
    presentation === "scorecard"
      ? assertSteps.filter((step) => !isAdvisoryAssert(step))
      : assertSteps;
  const checkStatuses = gatingSteps.map((s) =>
    resolveStatus(s, intsByStep.get(s.id), stepStatusById, resultByStep, stepResultsAuthoritative),
  );
  const checkTotal = checkStatuses.length;
  const checksPassed = checkStatuses.filter((s) => s === "ok").length;
  const checksFailed = checkStatuses.filter((s) => s === "fail").length;
  const warned =
    presentation === "scorecard"
      ? assertSteps
          .filter(isAdvisoryAssert)
          .map((s) => resolveStatus(s, intsByStep.get(s.id), stepStatusById, resultByStep, stepResultsAuthoritative))
          .filter((status) => status === "fail").length
      : 0;

  // The full screen recording lives on the App tab ("REPLAY"); Steps shows the
  // per-step artifacts inline, so it doesn't repeat the video here.

  return (
    <div
      className={cn("flex flex-col gap-2 p-3", className)}
      data-testid="step-replay-view"
    >
      {verdict ? (
        <StepsVerdictHeader
          verdict={verdict}
          verdictWord={verdictWord}
          checkTotal={checkTotal}
          checksPassed={checksPassed}
          checksFailed={checksFailed}
          warned={warned}
        />
      ) : null}
      {steps.map((step, i) => {
        const meta = KIND_META[step.kind];
        const status = resolveStatus(
          step,
          intsByStep.get(step.id),
          stepStatusById,
          resultByStep,
          stepResultsAuthoritative,
        );
        const tone = statusTone(status);
        const sMeta = STATUS_META[tone];
        const statusLabel = tone === "ok" && !isAssertStep(step)
          ? "Executed"
          : sMeta.label;
        const obs = obsByStep.get(step.id) ?? [];
        const ints = intsByStep.get(step.id) ?? [];
        const runEvidence = stepEvidenceById?.get(step.id);
        const stepResult = resultByStep.get(step.id);
        const hasStepResult = Boolean(
          stepResult && (stepResult.status !== "pending" || stepResult.reason),
        );
        const active =
          selectedStepId === step.id || hoveredStepId === step.id;
        const expanded = inlineInspector && expandedStepId === step.id;
        const artifacts = obs.length > 0 || ints.length > 0 ? (
          <div className="flex flex-col gap-2 px-3 pb-3">
            {isPromptStep(step) ? (
              groupArtifactsByToolCall(obs, ints).map((g) => (
                <ToolCallArtifactGroup key={g.toolCallId} group={g} />
              ))
            ) : (
              <>
                {obs.map((o) => (
                  <RenderObservationCard
                    key={`obs-${o.toolCallId}-${o.ts}`}
                    observation={o}
                  />
                ))}
                {ints.map((s) => (
                  <InteractionRow
                    key={`int-${s.toolCallId}-${s.stepIndex}`}
                    step={s}
                  />
                ))}
              </>
            )}
          </div>
        ) : null;
        return (
          <div
            key={step.id}
            data-testid="step-replay-row"
            data-step-id={step.id}
            onMouseEnter={() => onHoverStep?.(step.id)}
            onMouseLeave={() => onHoverStep?.(null)}
            onClick={inlineInspector ? undefined : () => onSelectStep?.(step.id)}
            className={cn(
              "rounded-lg border bg-background/40 transition-colors",
              active ? "border-primary/50 bg-primary/5" : "border-border/50",
              onSelectStep && "cursor-pointer"
            )}
          >
            {inlineInspector ? (
              <button
                type="button"
                aria-label={`${expanded ? "Collapse" : "Expand"} evidence for step ${i + 1}`}
                aria-expanded={expanded}
                aria-controls={`step-evidence-${i}`}
                onClick={() => {
                  setExpandedStepId(expanded ? null : step.id);
                  onSelectStep?.(step.id);
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
              <span className="w-4 shrink-0 text-center text-xs tabular-nums text-muted-foreground">
                {i + 1}
              </span>
              <meta.Icon className={cn("h-3.5 w-3.5 shrink-0", meta.tint)} />
              <span className="shrink-0 text-xs font-medium text-foreground">
                {meta.label}
              </span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {stepSummary(step, presentation)}
              </span>
              {tone !== "unknown" ? (
                <span
                  className={cn(
                    "flex shrink-0 items-center gap-1 text-[11px]",
                    sMeta.cls
                  )}
                  title={statusLabel}
                >
                  <sMeta.Icon className="h-3.5 w-3.5" />
                </span>
              ) : (
                <CircleDot className="h-3 w-3 shrink-0 text-muted-foreground/30" />
              )}
              <ChevronDown
                className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform", expanded && "rotate-180")}
                aria-hidden
              />
              </button>
            ) : (
              <div className="flex items-center gap-2 px-3 py-2">
                <span className="w-4 shrink-0 text-center text-xs tabular-nums text-muted-foreground">{i + 1}</span>
                <meta.Icon className={cn("h-3.5 w-3.5 shrink-0", meta.tint)} />
                <span className="shrink-0 text-xs font-medium text-foreground">{meta.label}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{stepSummary(step, presentation)}</span>
                {tone !== "unknown" ? (
                <span className={cn("flex shrink-0 items-center gap-1 text-[11px]", sMeta.cls)} title={statusLabel}>
                    <sMeta.Icon className="h-3.5 w-3.5" />
                  </span>
                ) : <CircleDot className="h-3 w-3 shrink-0 text-muted-foreground/30" />}
              </div>
            )}

            {presentation === "scorecard" && isAdvisoryAssert(step) ? (
              <div className="px-3 pb-1 pl-9">
                <span
                  className={cn(
                    "rounded px-1.5 py-0.5 text-[10px] font-semibold",
                    EVAL_WARN_BADGE_STRONG_CLASS,
                  )}
                >
                  Advisory
                </span>
              </div>
            ) : null}

            {/*
              Why a failed step said nothing until now: `parseStepStatusById`
              keeps only `{stepId → status}` and drops the runner's own reason,
              so a red mark was the whole message. `assembleStepResults` has
              carried it all along.
            */}
            {!inlineInspector && presentation === "scorecard" &&
            (tone === "fail" || tone === "skipped") &&
            reasonByStep.get(step.id) ? (
              <p
                data-testid="step-replay-reason"
                className="px-3 pb-2 pl-9 text-[11px] text-muted-foreground"
              >
                {reasonByStep.get(step.id)}
              </p>
            ) : null}

            {inlineInspector ? (
              expanded ? (
                <div
                  id={`step-evidence-${i}`}
                  className="mx-3 mb-2 rounded-md border border-border/40 bg-background/50"
                  data-testid="step-inline-inspector"
                >
                  <div className="border-b border-border/40 px-3 py-2 text-xs font-medium text-foreground">
                    Outcome: {tone === "unknown" ? "Unavailable" : statusLabel}
                  </div>
                  {presentation === "scorecard" &&
                  !isAssertStep(step) &&
                  (tone === "fail" || tone === "skipped") &&
                  reasonByStep.get(step.id) ? (
                    <p className="px-3 pt-2 text-[11px] text-muted-foreground">
                      {reasonByStep.get(step.id)}
                    </p>
                  ) : null}
                  {isPromptStep(step) ? (
                    <StepPromptEvidence step={step} evidence={runEvidence} />
                  ) : null}
                  {isToolCallStep(step) ? (
                    <StepToolEvidence step={step} evidence={runEvidence} />
                  ) : null}
                  {isAssertStep(step) ? (
                    <div className="space-y-2 border-t border-border/30 px-3 py-3 text-xs">
                      <div>
                        <div className="font-medium text-foreground">Expected assertion</div>
                        <div className="mt-1 text-muted-foreground">{describeAssert(step, presentation)}</div>
                        <pre className="mt-1 overflow-auto whitespace-pre-wrap break-words text-muted-foreground">{JSON.stringify(step.assertion, null, 2)}</pre>
                      </div>
                      <div>
                        <div className="font-medium text-foreground">Observed outcome</div>
                        <div className="mt-1 text-muted-foreground">
                          {stepResult && stepResult.status !== "pending"
                            ? STATUS_META[statusTone(stepResult.status)].label
                            : "Unavailable"}
                        </div>
                        {stepResult?.reason ? <p className="mt-1 text-muted-foreground">{stepResult.reason}</p> : null}
                      </div>
                    </div>
                  ) : null}
                  {obs.length === 0 && ints.length === 0 && !runEvidence && !hasStepResult ? (
                    <div className="px-3 py-2 text-xs text-muted-foreground" role="status" data-testid="step-inline-missing">
                      No recorded evidence for this step.
                    </div>
                  ) : null}
                  {artifacts}
                </div>
              ) : null
            ) : null}

            {!inlineInspector ? artifacts : null}
          </div>
        );
      })}
    </div>
  );
}

/** Map an iteration verdict to the shared status tone vocabulary + a label. */
function verdictMeta(verdict: StepVerdict | null): {
  label: string;
  Icon: LucideIcon;
  cls: string;
} {
  switch (verdict) {
    case "passed":
      return { ...STATUS_META.ok, label: "Passed" };
    case "failed":
      return { ...STATUS_META.fail, label: "Failed" };
    case "pending":
      return { ...STATUS_META.running, label: "Running" };
    case "cancelled":
      return { ...STATUS_META.skipped, label: "Cancelled" };
    default:
      return { ...STATUS_META.unknown, label: "Not run" };
  }
}

/**
 * Overall deterministic verdict for the iteration, sitting atop the step list —
 * the answer to "did it pass, and how many assertions held" before you scan the
 * per-step rows below. The advisory LLM judge verdict is pinned separately above
 * the tab row by the caller, so it is intentionally not repeated here.
 */
function StepsVerdictHeader({
  verdict,
  verdictWord,
  checkTotal,
  checksPassed,
  checksFailed,
  warned,
}: {
  verdict: StepVerdict;
  verdictWord?: string;
  checkTotal: number;
  checksPassed: number;
  checksFailed: number;
  warned: number;
}) {
  const derived = verdictMeta(verdict);
  const meta = verdictWord ? { ...derived, label: verdictWord } : derived;
  return (
    <div
      data-testid="steps-verdict-header"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-border/50 bg-muted/15 px-3 py-2"
    >
      <span className="flex shrink-0 items-center gap-1.5">
        <meta.Icon className={cn("size-4", meta.cls)} aria-hidden />
        <span className={cn("text-sm font-semibold", meta.cls)}>
          {meta.label}
        </span>
      </span>

      {checkTotal > 0 ? (
        <span className="text-xs text-muted-foreground">
          {checksPassed} of {checkTotal} assertion
          {checkTotal === 1 ? "" : "s"} passed
          {checksFailed > 0 ? (
            <span className="text-destructive">
              {" "}
              · {checksFailed} failed
            </span>
          ) : null}
        </span>
      ) : null}
      {warned > 0 ? (
        <span className={cn("text-xs", EVAL_WARN_BADGE_STRONG_CLASS)}>
          {checkTotal > 0 ? " · " : ""}
          {warned} advisory
        </span>
      ) : null}
    </div>
  );
}

/** A model-driven tool call's artifacts, grouped under a `prompt` turn. */
type ToolCallArtifacts = {
  toolCallId: string;
  /** The tool that issued the call (from a render observation; interactions
   *  carry only `toolCallId`, so a call with interactions but no render shows
   *  none). */
  toolName?: string;
  /** Earliest artifact timestamp — orders calls chronologically within the turn. */
  firstTs: number;
  observations: EvalTraceWidgetRenderObservationView[];
  interactions: EvalTraceBrowserInteractionStepView[];
};

/**
 * Group a `prompt` turn's artifacts by the tool call that produced them. The
 * model's tool calls have no authored step of their own, so the executor stamps
 * their renders/interactions with the prompt step's id (they bucket onto the
 * prompt). Re-grouping by `toolCallId` restores SEP-1865's prompt → call → view
 * hierarchy: every view is attributed to the call that instantiated it, which is
 * guaranteed to exist (unlike an optional matching assertion). Ordered by first
 * artifact time so the calls read in the sequence the model made them.
 */
function groupArtifactsByToolCall(
  observations: EvalTraceWidgetRenderObservationView[],
  interactions: EvalTraceBrowserInteractionStepView[]
): ToolCallArtifacts[] {
  const byId = new Map<string, ToolCallArtifacts>();
  const ensure = (toolCallId: string, ts: number, toolName?: string) => {
    let g = byId.get(toolCallId);
    if (!g) {
      g = {
        toolCallId,
        toolName,
        firstTs: ts,
        observations: [],
        interactions: [],
      };
      byId.set(toolCallId, g);
    } else {
      if (!g.toolName && toolName) g.toolName = toolName;
      if (ts < g.firstTs) g.firstTs = ts;
    }
    return g;
  };
  for (const o of observations) {
    ensure(o.toolCallId, o.ts, o.toolName).observations.push(o);
  }
  for (const s of interactions) {
    ensure(s.toolCallId, s.ts).interactions.push(s);
  }
  return Array.from(byId.values()).sort((a, b) => a.firstTs - b.firstTs);
}

/**
 * One model tool call within a prompt turn: a thin "Tool call · <name>" header
 * over a left rail, with the call's rendered view(s) and interaction(s) nested
 * underneath. The rail makes the view read as the call's artifact, not the
 * prompt's.
 */
function ToolCallArtifactGroup({ group }: { group: ToolCallArtifacts }) {
  return (
    <div
      className="ml-1 flex flex-col gap-2 border-l-2 border-border/40 pl-3"
      data-testid="step-tool-call-group"
      data-tool-call-id={group.toolCallId}
    >
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Wrench className="h-3 w-3 shrink-0 text-violet-600 dark:text-violet-400" />
        <span className="font-medium text-foreground">Tool call</span>
        {group.toolName ? (
          <span className="truncate font-mono">{group.toolName}</span>
        ) : null}
      </div>
      {group.observations.map((o) => (
        <RenderObservationCard
          key={`obs-${o.toolCallId}-${o.ts}`}
          observation={o}
        />
      ))}
      {group.interactions.map((s) => (
        <InteractionRow key={`int-${s.toolCallId}-${s.stepIndex}`} step={s} />
      ))}
    </div>
  );
}

/** Compact render of one recorded interaction artifact (screenshot + effects). */
function InteractionRow({
  step,
}: {
  step: EvalTraceBrowserInteractionStepView;
}) {
  const ok = step.assertion ? step.assertion.passed : step.ok;
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border/40 bg-muted/10 p-3">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="truncate font-mono text-muted-foreground">
          {step.action}
          {step.locatorLabel ? ` · ${step.locatorLabel}` : ""}
        </span>
        {ok === false ? (
          <span className="shrink-0 text-destructive">
            failed
          </span>
        ) : ok === true ? (
          <span className="shrink-0 text-success">
            ok
          </span>
        ) : null}
      </div>

      {step.assertion?.reason ? (
        <p className="text-[11px] text-muted-foreground">
          {step.assertion.reason}
        </p>
      ) : null}

      {step.screenshotUrl ? (
        <ArtifactImage
          src={step.screenshotUrl}
          alt={`${step.action} step`}
          className="w-full rounded border border-border/60"
        />
      ) : null}

      {step.widgetToolCalls && step.widgetToolCalls.length > 0 ? (
        <div className="flex flex-col gap-0.5 text-[11px]">
          {step.widgetToolCalls.map((c, i) => (
            <span key={i} className="truncate font-mono text-muted-foreground">
              ↳ fired {c.name}
              {c.ok === false ? " (failed)" : ""}
            </span>
          ))}
        </div>
      ) : null}

      {step.followUps && step.followUps.length > 0 ? (
        <div className="flex flex-col gap-0.5 text-[11px]">
          {step.followUps.map((text, i) => (
            <span key={i} className="truncate text-muted-foreground">
              ↳ sent message: {text}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function bucketBy<T extends { authoredStepId?: string }>(
  rows: T[]
): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    if (!row.authoredStepId) continue;
    const list = map.get(row.authoredStepId);
    if (list) list.push(row);
    else map.set(row.authoredStepId, [row]);
  }
  return map;
}

/** Prefer authoritative persisted outcomes; otherwise use the live status or
 *  legacy per-step artifacts. */
function resolveStatus(
  step: TestStep,
  ints: EvalTraceBrowserInteractionStepView[] | undefined,
  stepStatusById?: Map<string, EvalStepStatus>,
  stepResultsById?: Map<string, EvalStepReplay>,
  stepResultsAuthoritative = false,
): EvalStepStatus | undefined {
  if (stepResultsAuthoritative) {
    const persisted = stepResultsById?.get(step.id);
    return persisted && persisted.status !== "pending" ? persisted.status : undefined;
  }
  const live = stepStatusById?.get(step.id);
  if (live) return live;
  const rows = ints ?? [];
  if (isAssertStep(step)) {
    const verdict = rows.find((r) => r.assertion);
    if (verdict?.assertion) return verdict.assertion.passed ? "ok" : "fail";
  }
  if (isInteractStep(step) && rows.length > 0) {
    return rows.every((r) => r.ok !== false) ? "ok" : "fail";
  }
  return undefined;
}
