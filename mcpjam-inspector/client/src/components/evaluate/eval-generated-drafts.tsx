import { useAvailableModels } from "@/hooks/use-available-models";
import { RunIterationControl } from "./run-iteration-control";
import { EvalModelChoices } from "./eval-model-choices";
import { useSuiteHarnessTargets } from "@/hooks/use-suite-harness-targets";
import { explicitModelIds } from "@/components/environment-composer/environment-stack";
import type { GeneratedDraft } from "@/lib/mcpjam-agent/eval-workspace";
import { EVAL_DESCRIBE_ONLY_AGENT } from "@/shared/eval-agent-scope";
import { isGenerationServerDiscoveryError } from "@/shared/eval-generation-errors";
import { useEffect, useRef, useState } from "react";
import { CheckCircle2, ChevronDown, Loader2, Trash2 } from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@mcpjam/design-system/collapsible";
import {
  openEvalChat,
  useEvalPromptQueue,
} from "@/lib/mcpjam-agent/eval-scope";
import { cn } from "@/lib/utils";
import {
  evalSurfaceCardClass,
  evalSurfaceHeaderClass,
} from "../evals/eval-surface-chrome";
import { Button } from "@mcpjam/design-system/button";
import { Badge } from "@mcpjam/design-system/badge";
import { Input } from "@mcpjam/design-system/input";
import { CaseSpine } from "./case-spine/case-spine";
import { GeneratedDraftSteps } from "./case-steps/draft-case-steps";
import { useTestCaseStepsEditorEnabled } from "@/hooks/use-test-case-steps-editor-enabled";
import { caseViewModel } from "./case-workspace/case-view-model";
import { isDeletedServerError } from "../evals/deleted-server-helpers";
import {
  useEvalGeneration,
  evalSuiteKey,
  editGeneratedDraft,
  saveGeneratedDraft,
  removeGeneratedDraft,
  importedDraftBlockedReason,
  importedDraftBlockedBadge,
  draftCheckSummary,
  followAuthoringJob,
  controlAuthoringJob,
} from "@/lib/mcpjam-agent/eval-workspace";
import type { EvalAgentScope } from "@/shared/eval-agent-scope";
import { describeMCPJamLimitMessage } from "@/lib/mcpjam-limit";

/**
 * Convex rejects a mutation with `OptimisticConcurrencyControlFailure` when two
 * writers touch the same document at once — here, two draft saves landing on
 * the same suite. The raw message is a JSON blob whose readable text sits one
 * level down, so match the whole string rather than a parsed field.
 */
export function isWriteConflictMessage(message: string): boolean {
  return /OptimisticConcurrencyControlFailure/i.test(message);
}

/** Named the retry, because retrying is the entire fix. */
const WRITE_CONFLICT_MESSAGE =
  "Another change to this suite landed first. Try adding it again.";

/**
 * The one place a stored draft/generation error becomes user-facing copy. The
 * store keeps the wire message verbatim on purpose, so the shaping happens at
 * render: a model limit gets the catalog sentence, a write conflict gets the
 * retry line, and anything else is shown as-is.
 */
/**
 * A validation failure inside the authoring model's reply is not addressed to
 * the reader. It arrives as a serialized issue array — `[{"code":
 * "invalid_type","expected":"string","path":["drafts",0,"additions",0,"id"]…}]`
 * — which names a field of a contract they cannot see and cannot act on. The
 * job retries these itself, so the only honest thing to say is what is
 * happening.
 */
function isModelContractError(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) return false;
  try {
    const parsed = JSON.parse(trimmed);
    const issues = Array.isArray(parsed) ? parsed : [parsed];
    return issues.some(
      (issue) =>
        issue && typeof issue === "object" && "code" in issue && "path" in issue,
    );
  } catch {
    // Backend caps job.error at 2,000 chars, which can truncate a serialized
    // Zod issue array mid-JSON. Still recognize it so raw Zod text never shows.
    return (
      /"code"\s*:\s*"[^"]+"/.test(trimmed) && /"path"\s*:\s*\[/.test(trimmed)
    );
  }
}

function isModelReplyParseError(message: string): boolean {
  const trimmed = message.trim();
  return (
    /^invalid_output:/i.test(trimmed) ||
    /Unexpected (?:non-whitespace character after JSON|end of JSON input|token .*JSON)/i.test(
      trimmed,
    ) ||
    /Unterminated string in JSON/i.test(trimmed) ||
    /in JSON at position \d+/i.test(trimmed)
  );
}

export function describeEvalDraftError(
  message: string,
  options?: { retrying?: boolean },
): string {
  if (isGenerationServerDiscoveryError(message)) {
    return message;
  }
  if (isModelContractError(message) || isModelReplyParseError(message)) {
    return options?.retrying
      ? "The model's reply did not match the case contract. Retrying."
      : "Couldn't generate valid cases from the model's reply. Try generating again.";
  }
  return (
    describeMCPJamLimitMessage(message) ??
    (isWriteConflictMessage(message) ? WRITE_CONFLICT_MESSAGE : message)
  );
}

/**
 * Save drafts ONE AT A TIME. Every `saveGeneratedDraft` ends in a mutation that
 * reads and writes the same `testSuite` document, so firing them together loses
 * the optimistic-concurrency check and all but one fail. Serializing removes
 * the collision at its source — no retry needed.
 *
 * Keeps going after a failure: `saveGeneratedDraft` swallows its own error onto
 * the draft, so the failures stay in the list and the successes drop out, the
 * same as before.
 */
async function saveDraftsSequentially(
  scope: EvalAgentScope,
  drafts: ReadonlyArray<{ id: string }>,
): Promise<void> {
  for (const draft of drafts) {
    await saveGeneratedDraft(scope, draft.id);
  }
}

export function EvalGeneratedDrafts({
  projectId,
  suiteId,
  suiteName,
  visibleDraftIds,
  hideChat = false,
  saveVisibleOnly = false,
  defaultOpen = true,
  onChangeServers,
}: {
  projectId: string;
  suiteId: string;
  suiteName: string;
  visibleDraftIds?: ReadonlySet<string>;
  hideChat?: boolean;
  saveVisibleOnly?: boolean;
  defaultOpen?: boolean;
  /** Open suite settings when a saved authoring job failed due to a deleted server. */
  onChangeServers?: () => void;
}) {
  const scope: EvalAgentScope = {
    kind: "evals",
    version: 1,
    id: "review",
    projectId,
    suiteId,
    suiteName,
  };
  const [reviewing, setReviewing] = useState<string | null>(null);
  const state = useEvalGeneration((s) => s.suites[evalSuiteKey(scope)]);
  const stepsEditor = useTestCaseStepsEditorEnabled() === true;
  useEffect(() => {
    if (state?.authoringJobId)
      void followAuthoringJob({ projectId, suiteId }, state.authoringJobId);
  }, [projectId, suiteId, state?.authoringJobId]);
  const [open, setOpen] = useState(defaultOpen);
  const initialReviewRequest = useRef(state?.reviewRequestId);
  useEffect(() => {
    if (
      state?.reviewRequestId &&
      state.reviewRequestId !== initialReviewRequest.current
    ) {
      initialReviewRequest.current = state.reviewRequestId;
      setOpen(true);
    }
  }, [state?.reviewRequestId]);
  // A running or failed authoring job owns the status line and its
  // cancel/retry control before it has produced a single draft. A bare
  // `error` does NOT: generation writes its failures to the same per-suite
  // store, and the generation workspace already renders them — opening this
  // panel for one put the identical message on screen twice and revived an
  // empty draft section after a failed generation.
  const authoringVisible = !saveVisibleOnly && Boolean(state?.authoringJobId);
  if (!state || (!state.drafts.length && !authoringVisible))
    return saveVisibleOnly ? (
      <p role="status" className="text-sm">
        All tests in this batch are saved.
      </p>
    ) : null;
  const visibleDrafts = visibleDraftIds
    ? state.drafts.filter((draft) => visibleDraftIds.has(draft.id))
    : state.drafts;
  if (!visibleDrafts.length && saveVisibleOnly)
    return (
      <p role="status" className="text-sm">
        All tests in this batch are saved.
      </p>
    );
  if (!visibleDrafts.length && !authoringVisible) return null;
  const revealing =
    !saveVisibleOnly && visibleDrafts.length < state.drafts.length;
  const saveTargets = saveVisibleOnly ? visibleDrafts : state.drafts;
  // A flagged draft is writable, so it is not "blocked" — but adding it with
  // one click is exactly what the flag exists to prevent, so Add all leaves it
  // behind and the reader saves it on its own.
  const readyTargets = saveTargets.filter(
    (draft) => !importedDraftBlockedReason(draft) && !draftCheckSummary(draft),
  );
  const saving = saveTargets.some((draft) => draft.saving);
  const running = !saveVisibleOnly && state.status === "running";
  /**
   * An import and a generation are different jobs and this panel serves both,
   * so it says which one it is. "Draft" named neither: the reader imported a
   * document or generated from their tools, and never asked for a draft.
   */
  const importing =
    state.authoringSource === "import" ||
    state.authoringSource === "markdown" ||
    state.drafts.some((draft) => draft.authoring?.source);
  const noun = importing ? "import" : "generation";
  const heading = running
    ? importing
      ? "Importing test cases"
      : "Generating test cases"
    : importing
      ? "Review imported cases"
      : state.authoringSource
        ? "Review generated cases"
        : "Review draft cases";
  /**
   * Counts, not a verdict. Every case here WAS written; some of them cannot be
   * added until a person decides something. A cross would say the import
   * broke, which it did not, so the numbers carry it and the button says how
   * many it will actually add.
   */
  const written = state.drafts.length;
  const ready = readyTargets.length;
  const statusLine = running
    ? written
      ? `${written} written so far`
      : importing
        ? "Reading your document"
        : "Generating cases"
    : written === ready
      ? `${written} ${written === 1 ? "case" : "cases"} written`
      : `${written} cases written · ${ready} ready to add`;
  return (
    <Collapsible open={open} onOpenChange={setOpen} asChild>
      <section
        className={cn(evalSurfaceCardClass, "group/drafts overflow-hidden")}
        aria-label="Generated case drafts"
      >
        <div
          className={cn(
            evalSurfaceHeaderClass,
            "flex flex-wrap items-center justify-between gap-3 bg-muted/55 px-4 py-3 group-data-[state=closed]/drafts:border-b-0",
          )}
        >
          <h3>
            <CollapsibleTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="group h-8 gap-2 px-0 text-sm font-semibold text-foreground"
              >
                <ChevronDown
                  className="size-4 -rotate-90 transition-transform group-data-[state=open]:rotate-0"
                  aria-hidden
                />
                {heading}
              </Button>
            </CollapsibleTrigger>
          </h3>
          {!saveVisibleOnly && (state.authoringJobId || written > 0) && (
            <p
              role="status"
              className="flex items-center gap-2 text-xs text-muted-foreground"
            >
              {running ? (
                <Loader2
                  className="size-4 animate-spin motion-reduce:animate-none"
                  aria-hidden
                />
              ) : (
                written > 0 && (
                  <CheckCircle2
                    className={cn(
                      "size-4",
                      written === ready ? "text-success" : "text-muted-foreground",
                    )}
                    aria-hidden
                  />
                )
              )}
              {statusLine}
            </p>
          )}
          {state.authoringJobId &&
            (running ? (
              <Button
                // Stopping is the way out, not the thing the reader came to do,
                // so it does not carry an outline against the primary action.
                variant="ghost"
                size="sm"
                onClick={() => void controlAuthoringJob(scope, "cancel")}
              >
                {`Cancel ${noun}`}
              </Button>
            ) : isDeletedServerError(state.error) ? (
              onChangeServers && (
                <Button variant="outline" size="sm" onClick={onChangeServers}>
                  Suite settings
                </Button>
              )
            ) : (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void controlAuthoringJob(scope, "retry")}
              >
                {`Try the ${noun} again`}
              </Button>
            ))}
          {state.drafts.length > 0 && (
            <Button
              size="sm"
              disabled={saving || running || revealing || !readyTargets.length}
              onClick={() => void saveDraftsSequentially(scope, readyTargets)}
            >
              {saving
                ? "Adding cases…"
                : saveVisibleOnly
                  ? "Save all"
                  : ready < saveTargets.length
                    ? `Add the ${ready} ready ${ready === 1 ? "case" : "cases"}`
                    : "Add all to suite"}
            </Button>
          )}
        </div>
        <CollapsibleContent className="space-y-4 p-4">
          <p className="text-xs text-muted-foreground">
            {running
              ? "Cases appear here as they are written."
              : "Not in your suite yet, so they will not run. Add the ones you want."}
          </p>
          {/* Reaching here means there ARE drafts or an authoring job — the
              early return above handles the bare-error case, which belongs to
              the generation workspace. */}
          {!saveVisibleOnly && state.error && (
            <p role="alert" className="text-sm text-destructive">
              {describeEvalDraftError(state.error, { retrying: running })}
            </p>
          )}
          {visibleDrafts.map((draft) => {
            // An imported draft opens in the step editor. The collapsed card
            // shows a prompt and a paragraph about the case; what a reader has
            // to agree to is the CASE — its tool calls, its assertions — and
            // making them click into each one hid exactly that. Generated
            // drafts keep the summary list: there are twenty of them.
            const expanded =
              reviewing === draft.id ||
              (reviewing === null && Boolean(draft.authoring?.source));
            const blockedReason = importedDraftBlockedReason(draft);
            const blockedBadge = importedDraftBlockedBadge(draft);
            const checkSummary = blockedReason
              ? undefined
              : draftCheckSummary(draft);
            const locked = draft.saving || Boolean(draft.authoringPrepared);
            const prompt = draft.input.steps?.find(
              (step) => step.kind === "prompt",
            );
            return (
              <article
                key={draft.id}
                aria-label={`Draft: ${draft.input.title || "Untitled draft"}`}
                className={cn(
                  "space-y-4 rounded-xl border bg-card px-5 py-4 transition-colors",
                  expanded ? "border-card-foreground/50" : "border-border",
                )}
              >
                <header className="flex items-start gap-3">
                  <h4 className="min-w-0 break-words text-sm font-semibold">
                    {draft.input.title || "Untitled draft"}
                  </h4>
                  {blockedBadge && (
                    <Badge variant="destructive" title={blockedReason}>
                      {blockedBadge}
                    </Badge>
                  )}
                  {checkSummary && (
                    <Badge
                      variant="outline"
                      className="border-warning/45 bg-warning/20 text-warning-foreground"
                      title={checkSummary}
                    >
                      Check before saving
                    </Badge>
                  )}
                  <span className="flex-1" />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-8 shrink-0 text-muted-foreground hover:text-destructive"
                    aria-label={`Remove ${
                      draft.input.title || "untitled draft"
                    }`}
                    title="Remove draft"
                    disabled={locked}
                    onClick={() => {
                      removeGeneratedDraft(scope, draft.id);
                      if (reviewing === draft.id) setReviewing(null);
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </header>
                {expanded ? (
                  <div id={`review-${draft.id}`} className="space-y-4">
                    <label className="block space-y-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                        Case title
                      </span>
                      <Input
                        aria-label="Generated case title"
                        value={draft.input.title}
                        disabled={locked}
                        onChange={(e) =>
                          editGeneratedDraft(scope, draft.id, draft.revision, {
                            title: e.target.value,
                          })
                        }
                      />
                    </label>
                    {draft.authoring && (
                      <AuthoringDraftSettings
                        scope={scope}
                        draft={draft}
                        disabled={locked}
                      />
                    )}
                    {stepsEditor ? (
                      <GeneratedDraftSteps
                        scope={scope}
                        generated={draft}
                        availableTools={state?.availableTools ?? []}
                        readOnly={locked}
                      />
                    ) : (
                      <CaseSpine
                        steps={caseViewModel("draft", draft.input).steps}
                        matchOptions={draft.input.matchOptions}
                        onMatchOptionsChange={(matchOptions) =>
                          editGeneratedDraft(scope, draft.id, draft.revision, {
                            matchOptions,
                          })
                        }
                        expectedOutput={draft.input.expectedOutput}
                        onExpectedOutputChange={(expectedOutput) =>
                          editGeneratedDraft(scope, draft.id, draft.revision, {
                            expectedOutput,
                          })
                        }
                        predicates={draft.input.predicates}
                        onPredicatesChange={(predicates) =>
                          editGeneratedDraft(scope, draft.id, draft.revision, {
                            predicates,
                          })
                        }
                        availableTools={state?.availableTools ?? []}
                        suiteServers={state?.suiteServers ?? []}
                        evalValidationBorderClass="border-border"
                        readOnly={locked}
                        onStepsChange={(steps) =>
                          editGeneratedDraft(scope, draft.id, draft.revision, {
                            steps,
                          })
                        }
                      />
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Input prompt
                    </p>
                    <p className="line-clamp-2 text-[13px] leading-relaxed">
                      {prompt?.kind === "prompt" && prompt.prompt.trim()
                        ? prompt.prompt
                        : "Open this draft to review its steps and assertions."}
                    </p>
                  </div>
                )}
                <footer className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    className="rounded-md"
                    aria-label={`Add ${
                      draft.input.title || "untitled draft"
                    } to suite`}
                    disabled={draft.saving || Boolean(blockedReason)}
                    title={blockedReason}
                    onClick={() => void saveGeneratedDraft(scope, draft.id)}
                  >
                    {draft.saving
                      ? "Adding…"
                      : draft.authoringPrepared
                        ? "Retry save"
                        : checkSummary
                          ? "Save anyway"
                          : "Add to suite"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="rounded-md"
                    aria-expanded={expanded}
                    aria-controls={expanded ? `review-${draft.id}` : undefined}
                    onClick={() => setReviewing(expanded ? "" : draft.id)}
                  >
                    {expanded ? "Close editor" : "Review case"}
                  </Button>
                  {!hideChat && !EVAL_DESCRIBE_ONLY_AGENT && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="rounded-md text-secondary-foreground"
                      onClick={() => {
                        const sessionId = openEvalChat({
                          projectId,
                          suiteId,
                          suiteName,
                        });
                        useEvalPromptQueue
                          .getState()
                          .enqueue(
                            sessionId,
                            `Read the generated draft titled ${JSON.stringify(
                              draft.input.title,
                            )} and suggest a focused improvement to its steps and assertions. Do not save it or generate more cases.`,
                          );
                      }}
                    >
                      Refine with chat
                    </Button>
                  )}
                </footer>
                {draft.error && (
                  <p role="alert" className="mt-3 text-xs text-destructive">
                    {describeEvalDraftError(draft.error)}
                  </p>
                )}
              </article>
            );
          })}
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}

function AuthoringDraftSettings({
  scope,
  draft,
  disabled,
}: {
  scope: EvalAgentScope;
  draft: GeneratedDraft;
  disabled: boolean;
}) {
  // A draft's models run on every client the suite runs on, so the catalog
  // loads what they need (a Cursor client's account models) and locks for them.
  const harnessTargets = useSuiteHarnessTargets(
    scope.projectId,
    scope.suiteId,
  );
  const {
    availableModels,
    requireOrgKeys,
    onManageOrgProviders,
    onAddProvider,
  } = useAvailableModels({ projectId: scope.projectId, harnessTargets });
  return (
    <div className="space-y-4">
      <RunIterationControl
        value={String(draft.input.runs ?? 5)}
        disabled={disabled}
        onChange={(value) =>
          editGeneratedDraft(scope, draft.id, draft.revision, {
            runs: Number(value),
          })
        }
      />
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          disabled={disabled}
          checked={draft.input.isNegativeTest ?? false}
          onChange={(event) =>
            editGeneratedDraft(scope, draft.id, draft.revision, {
              isNegativeTest: event.target.checked,
            })
          }
        />
        Negative test
      </label>
      <p className="text-sm text-muted-foreground">
        No model override uses the suite models.
      </p>
      <EvalModelChoices
        testId="authoring-models"
        disabled={disabled}
        // Drafts store model ids alone, so an effort picked here would be lost.
        effortEditable={false}
        availableModels={availableModels}
        harnessTargets={harnessTargets}
        requireOrgKeys={requireOrgKeys}
        onManageOrgProviders={onManageOrgProviders}
        onAddProvider={onAddProvider}
        value={{
          includeClientDefaults: false,
          // A draft persisted by an older build, or staged from a case that
          // inherits the suite's models, carries no list of its own.
          explicitTargets: (draft.input.models ?? []).map((model) => ({
            modelId: model.model,
          })),
        }}
        onChange={(value) =>
          editGeneratedDraft(scope, draft.id, draft.revision, {
            // Drafts store model ids alone: one entry per id.
            models: explicitModelIds(value).flatMap((id) => {
              const model = availableModels.find(
                (model) => String(model.id) === id,
              );
              return model
                ? [{ model: id, provider: String(model.provider) }]
                : (draft.input.models ?? []).filter(
                    (model) => model.model === id,
                  );
            }),
          })
        }
      />
    </div>
  );
}
