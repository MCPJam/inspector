/**
 * The per-check rows inside a suite: live check results, OAuth flow steps,
 * and the not-yet-run catalog preview.
 */

import { useAutofilledRun } from "@/hooks/use-autofilled-run";
import { JsonText } from "@/components/ui/json-editor/json-highlighter";
import { useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  MinusCircle,
} from "lucide-react";
import type { OAuthConformanceStepResult } from "@mcpjam/sdk";
import {
  conformanceCheckSourceUrl,
  isTimedOutCheck,
  isMissingInputCheck,
  missingInputMessage,
  noTaskCreatedMessage,
} from "@mcpjam/sdk/browser";
import { Checkbox } from "@mcpjam/design-system/checkbox";
import { Button } from "@mcpjam/design-system/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@mcpjam/design-system/collapsible";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import { cn } from "@/lib/utils";
import { Collapse, StatusIcon } from "./conformance-ui";
import { useConformanceSourceVersion } from "./conformance-source-version";

/** One row in a suite's "what this will run" preview, before any run. */
export interface CatalogEntry {
  id: string;
  title: string;
  /** One-line explanation, revealed on click. */
  description?: string;
  /** Era restriction, shown only when no version is pinned. */
  note?: string;
}

function formatDetailLabel(label: string) {
  if (label === "probes") return "Requests tested";
  if (label === "taskId") return "Task ID";
  if (label === "toolCountIncludingInvalid")
    return "Tool count (incl. invalid x-mcp-header tools)";
  return label
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/^\w/, (char) => char.toUpperCase());
}

function formatDetailValue(value: unknown) {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") return value;
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return String(value);
  }

  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/**
 * What went wrong, under the explanation in an open row. A shut row shows only
 * its title, whatever the status, so every row opens the same way. Red means
 * a failure that counts; skip reasons and unscored findings use the neutral box.
 */
function ResultMessage({
  message,
  tone,
}: {
  message: string;
  tone: "error" | "neutral";
}) {
  return (
    <span
      className={cn(
        "block rounded-sm border px-2 py-1.5 text-sm whitespace-pre-wrap break-words",
        tone === "error"
          ? "border-red-500/20 bg-red-500/5 text-red-600 dark:text-red-400"
          : "border-border/60 bg-muted/30 text-muted-foreground",
      )}
    >
      {message}
    </span>
  );
}

export function pendingIdSet(
  result: { profile?: { pendingCheckIds?: string[] } } | undefined,
): Set<string> {
  return new Set(result?.profile?.pendingCheckIds ?? []);
}

/** Says a result row opens: nothing else on it does. */
/**
 * The status icon has no text, and a shut row shows no message, so screen
 * readers get the result from this hidden label on the row button.
 */
function RowStatusLabel({
  status,
  skipReason,
}: {
  status: string;
  skipReason?: string;
}) {
  const label =
    status === "passed"
      ? "passed"
      : status === "failed"
        ? "failed"
        : skipReason === "could-not-run"
          ? "could not run"
          : "not applicable";
  return <span className="sr-only">{`, ${label}`}</span>;
}

function RowChevron({ expanded }: { expanded: boolean }) {
  return (
    <ChevronRight
      aria-hidden="true"
      className={cn(
        "mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
        expanded && "rotate-90",
      )}
    />
  );
}

/** The spec section a check is graded against, opened in a new tab. */
export function SourceLink({
  href,
  checkTitle,
  className,
}: {
  href: string;
  checkTitle: string;
  className?: string;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={href}
      aria-label={`Source for ${checkTitle} in the specification (opens in a new tab)`}
      className={cn(
        "inline-flex flex-shrink-0 items-center gap-0.5 rounded-sm text-xs text-muted-foreground underline decoration-muted-foreground/40 underline-offset-2 transition-colors hover:text-foreground hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      Source
      <ArrowUpRight aria-hidden="true" className="size-3" />
    </a>
  );
}

/**
 * A result row's always-visible line. The button opens the row; the source
 * link sits beside it rather than inside, since a link in a button is invalid
 * HTML and its click would toggle the row too. The chevron comes last, as on
 * every row, and opens the row on a pointer click like the button does.
 */
function ResultRowHeader({
  expanded,
  onToggle,
  title,
  sourceUrl,
  children,
}: {
  expanded: boolean;
  onToggle: () => void;
  /** The check's title, naming the source link for screen readers. */
  title: string;
  sourceUrl?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start gap-2.5 pr-1 transition-colors hover:bg-muted/30">
      <button
        type="button"
        className="flex min-w-0 flex-1 items-start gap-2.5 py-1.75 pl-7 text-left cursor-pointer"
        onClick={onToggle}
        aria-expanded={expanded}
      >
        {children}
      </button>
      {sourceUrl ? (
        <SourceLink
          href={sourceUrl}
          checkTitle={title}
          className="mt-1.75 py-0.5"
        />
      ) : null}
      <span
        aria-hidden="true"
        className="cursor-pointer py-1.75"
        onClick={onToggle}
      >
        <RowChevron expanded={expanded} />
      </span>
    </div>
  );
}

/**
 * The tag on a result that does not count toward the score: a check the
 * profile does not score yet, or an OAuth step the server's settings leave out.
 */
export function UnscoredTag() {
  return (
    <span
      title="Reported for information only. Unscored checks don't count toward the score or the verdict."
      className="shrink-0 rounded-sm border border-border/60 px-1 py-px text-xs leading-none text-muted-foreground"
    >
      unscored
    </span>
  );
}

/** On a check the server did not answer in time: untested, not failed. */
export function TimedOutTag() {
  return (
    <span
      title="The server did not answer in time, so this check is untested. It does not count as a failure."
      className="shrink-0 rounded-sm border border-warning/50 bg-warning/10 px-1 py-px text-xs leading-none text-warning-foreground"
    >
      Timed out
    </span>
  );
}

/**
 * On a check that needs an input before it can run (a tool to call). Amber
 * while a picked check has none, so it shows before anything is opened.
 */
export function NeedsInputTag({
  status,
  picked = true,
  advice = false,
  hint,
}: {
  status: "missing" | "set";
  picked?: boolean;
  /** On an advice row, which is left out, not "could not run", without one. */
  advice?: boolean;
  /** What to fill in, when it is not a tool. */
  hint?: string;
}) {
  const missing = status === "missing";
  return (
    <span
      title={
        hint ??
        (advice
          ? missing
            ? "Select a tool and fill in its required arguments before running this check."
            : "This advice calls the tool set for it."
          : missing
            ? "Select a tool and fill its required arguments before this check can run."
            : "This check calls the tool set for it.")
      }
      className={cn(
        "shrink-0 rounded-sm border px-1 py-px text-xs leading-none",
        missing && picked
          ? "border-warning/50 bg-warning/10 text-warning-foreground"
          : "border-border/60 text-muted-foreground",
      )}
    >
      {missing ? "Needs input" : "Input set"}
    </span>
  );
}

export function NotRunTag({ label = "Not run" }: { label?: string } = {}) {
  return (
    <span
      title="This check needs a setup change before it can run."
      className="shrink-0 rounded-sm border border-border/60 px-1 py-px text-xs leading-none text-muted-foreground"
    >
      {label}
    </span>
  );
}

/** Display fields shared by live checks and saved report cases. */
export interface CheckRowResult {
  aiAutofilled?: boolean;
  id: string;
  title: string;
  status: string;
  skipReason?: string;
  description?: string;
  durationMs?: number;
  error?: { message: string };
  details?: unknown;
  warnings?: string[];
}

function AutofilledTag({ id, saved }: { id: string; saved?: boolean }) {
  const run = useAutofilledRun();
  if (!(saved ?? run?.checkIds.has(id))) return null;
  return (
    <span
      className="shrink-0 rounded border border-border px-1.5 py-0.5 text-xs text-muted-foreground"
      title="Check the tool and inputs AI chose before troubleshooting this failure."
    >
      AI Autofilled
    </span>
  );
}

export function CheckRow({
  check,
  pending = false,
}: {
  check: CheckRowResult;
  pending?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const sourceVersion = useConformanceSourceVersion();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const missingInput = isMissingInputCheck(check);
  const eventGap = missingInput && check.id.startsWith("events-");
  const needsEvent = eventGap && (check.details as {missingInput?:string})?.missingInput === "eventsEvent";
  const detailEntries = Object.entries(check.details ?? {}).filter(
    ([key]) => key !== "missingInput" && key !== "missingInputMessage",
  );
  const warnings = check.warnings;

  return (
    <div className="border-b border-border/60 last:border-0">
      <ResultRowHeader
        expanded={expanded}
        onToggle={() => setExpanded((value) => !value)}
        title={check.title}
        sourceUrl={conformanceCheckSourceUrl(check.id, sourceVersion)}
      >
        <span className="mt-0.5">
          <StatusIcon
            status={check.status}
            skipReason={missingInput ? undefined : check.skipReason}
            muted={pending}
          />
        </span>
        {missingInput ? (
          <NotRunTag label={needsEvent ? "Needs input" : eventGap ? "Needs setup" : undefined} />
        ) : pending ? <UnscoredTag /> : null}
        {isTimedOutCheck(check) ? <TimedOutTag /> : null}
        <span
          className={cn(
            "min-w-0 flex-1 text-sm",
            check.status === "skipped" &&
              (missingInput || check.skipReason !== "could-not-run") &&
              "text-muted-foreground",
          )}
        >
          {check.title}
        </span>
        {check.status === "failed" && <AutofilledTag id={check.id} saved={check.aiAutofilled} />}
        {/* A missing-input row already says "Not run" in its tag. */}
        {missingInput ? null : (
          <RowStatusLabel status={check.status} skipReason={check.skipReason} />
        )}
        {/* A skipped check never ran: its 0ms says nothing. */}
        {check.status !== "skipped" && check.durationMs !== undefined && (
          <span className="flex-shrink-0 pt-0.5 text-xs text-muted-foreground">
            {check.durationMs}ms
          </span>
        )}
      </ResultRowHeader>
      <Collapse open={expanded}>
        <div className="space-y-2 pb-2 pl-14 pr-1">
          <div className="text-sm text-muted-foreground whitespace-pre-wrap break-words">
            {eventGap && !check.error ? missingInputMessage(check) : check.description}
          </div>
          {check.error && (
            <ResultMessage
              message={
                missingInputMessage(check) ??
                noTaskCreatedMessage(check) ??
                check.error.message
              }
              tone={
                check.status === "failed" && !pending ? "error" : "neutral"
              }
            />
          )}

          {detailEntries.length > 0 && (
            <Collapsible open={detailsOpen} onOpenChange={setDetailsOpen}>
              <CollapsibleTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="-ml-2 h-auto gap-1 px-2 py-1 text-sm text-muted-foreground"
                >
                  <ChevronRight
                    aria-hidden="true"
                    className={cn(
                      "size-3.5 transition-transform motion-reduce:transition-none",
                      detailsOpen && "rotate-90",
                    )}
                  />
                  More details
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent forceMount>
                <Collapse open={detailsOpen}>
                  <div className="mt-1 rounded-sm bg-muted/20 px-2 py-1.5 space-y-1">
                    {detailEntries.map(([key, value]) => (
                      <div key={key} className="text-sm">
                        <span className="font-medium text-foreground/80">
                          {formatDetailLabel(key)}:
                        </span>{" "}
                        <span className="text-muted-foreground whitespace-pre-wrap break-words">
                          <JsonText text={formatDetailValue(value)} />
                        </span>
                      </div>
                    ))}
                  </div>
                </Collapse>
              </CollapsibleContent>
            </Collapsible>
          )}

          {warnings && warnings.length > 0 && (
            <div className="rounded-sm bg-muted/20 px-2 py-1.5 text-sm text-muted-foreground">
              <div className="mb-1 flex items-center gap-1 font-medium text-foreground/70">
                <AlertTriangle className="h-3 w-3" />
                Warnings
              </div>
              <ul className="space-y-1 pl-4 list-disc">
                {warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          )}

        </div>
      </Collapse>
    </div>
  );
}

export function OAuthStepRow({
  step,
  pending = false,
}: {
  step: OAuthConformanceStepResult;
  /** Left out of the score by the server's settings: it ran, but is unscored. */
  pending?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  // Flow steps have no source entry, so only the post-flow checks link.
  const sourceVersion = useConformanceSourceVersion();

  return (
    <div className="border-b border-border/60 last:border-0">
      <ResultRowHeader
        expanded={expanded}
        onToggle={() => setExpanded((value) => !value)}
        title={step.title}
        sourceUrl={conformanceCheckSourceUrl(step.step, sourceVersion)}
      >
        <span className="mt-0.5">
          <StatusIcon
            status={step.status}
            skipReason={step.skipReason}
            muted={pending}
          />
        </span>
        {pending ? <UnscoredTag /> : null}
        <span className="min-w-0 flex-1 text-sm">{step.title}</span>
        {step.status === "failed" && <AutofilledTag id={step.step} />}
        <RowStatusLabel status={step.status} skipReason={step.skipReason} />
        {step.status !== "skipped" && (
          <span className="flex-shrink-0 pt-0.5 text-xs text-muted-foreground">
            {step.durationMs}ms
          </span>
        )}
      </ResultRowHeader>
      <Collapse open={expanded}>
        <div className="space-y-2 pb-2 pl-14 pr-1">
          <div className="text-sm text-muted-foreground whitespace-pre-wrap break-words">
            {step.summary}
          </div>
          {step.error && (
            <ResultMessage
              message={step.error.message}
              // An unscored failure is reported, not counted: grey, as in CheckRow.
              tone={step.status === "failed" && !pending ? "error" : "neutral"}
            />
          )}

          {typeof step.error?.details === "string" && (
            <div className="rounded-sm bg-muted/20 px-2 py-1.5 text-sm text-muted-foreground">
              <div className="mb-1 font-medium text-foreground/70">Details</div>
              <div className="whitespace-pre-wrap break-all font-mono text-xs">
                {step.error.details}
              </div>
            </div>
          )}

          {step.teachableMoments && step.teachableMoments.length > 0 && (
            <div className="rounded-sm bg-muted/20 px-2 py-1.5 text-sm text-muted-foreground">
              <div className="mb-1 font-medium text-foreground/70">
                Why this matters
              </div>
              <ul className="space-y-1 pl-4 list-disc">
                {step.teachableMoments.map((moment) => (
                  <li key={moment}>{moment}</li>
                ))}
              </ul>
            </div>
          )}

          {step.warnings && step.warnings.length > 0 && (
            <div className="rounded-sm bg-muted/20 px-2 py-1.5 text-sm text-muted-foreground">
              <div className="mb-1 flex items-center gap-1 font-medium text-foreground/70">
                <AlertTriangle className="h-3 w-3" />
                Warnings
              </div>
              <ul className="space-y-1 pl-4 list-disc">
                {step.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          )}

          {/* What was actually probed. Without this a reader is told the
              server "does not implement" something without learning which
              URLs were tried — the difference between a verdict and a fix. */}
          {step.httpAttempts && step.httpAttempts.length > 0 && (
            <div className="rounded-sm bg-muted/20 px-2 py-1.5 text-sm text-muted-foreground">
              <div className="mb-1 font-medium text-foreground/70">
                {step.httpAttempts.length === 1 ? "Request" : "Requests tried"}
              </div>
              <ul className="space-y-1">
                {step.httpAttempts.map((attempt, index) => (
                  <li
                    key={`${attempt.request.url}-${index}`}
                    className="flex items-baseline gap-2"
                  >
                    <span className="flex-shrink-0 font-mono text-xs uppercase text-foreground/60">
                      {attempt.request.method}
                    </span>
                    <span className="min-w-0 break-all font-mono text-xs">
                      {attempt.request.url}
                    </span>
                    {attempt.response && (
                      <span
                        className={`flex-shrink-0 font-mono text-xs ${
                          attempt.response.status >= 400
                            ? "text-red-400"
                            : "text-foreground/60"
                        }`}
                      >
                        {attempt.response.status}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

        </div>
      </Collapse>
    </div>
  );
}

/**
 * A not-yet-run check. Mirrors {@link CheckRow}'s interaction so the preview
 * and the real results read as the same list in two states.
 */
export function CatalogRow({
  entry,
  selected,
  onSelectedChange,
  children,
  tag,
  notApplicable,
}: {
  entry: CatalogEntry;
  /**
   * Shown under the row while it is open, e.g. the tool the check will call.
   * Every row starts closed, so a long list of checks stays short; a closed
   * row keeps its field mounted, so a draft and its validity survive. As a
   * function it gets whether the row is open, so an off check can render its
   * field only then.
   */
  children?: ReactNode | ((opened: boolean) => ReactNode);
  /** Shown after the title, e.g. that the check needs an input. */
  tag?: ReactNode;
  /**
   * Set, the row carries a checkbox showing whether it runs. Without
   * `onSelectedChange` the checkbox is disabled: the suite's own checkbox
   * decides for every row.
   */
  selected?: boolean;
  onSelectedChange?: (selected: boolean) => void;
  /**
   * Why the check has nothing to test on this server. Set, the row is shaded
   * and the reason shows as a tooltip; the checkbox still works.
   */
  notApplicable?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  // Like a result row, the link follows the revision the rows around it are
  // for: a saved run's, or the pin before a run.
  const sourceUrl = conformanceCheckSourceUrl(
    entry.id,
    useConformanceSourceVersion(),
  );
  const selectable = selected !== undefined;
  const extra = typeof children === "function" ? children(expanded) : children;
  // A row with a field opens even without a description, or the field could
  // never be reached.
  const expandable = Boolean(entry.description) || Boolean(extra);
  const title = (
    <button
      type="button"
      className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left transition-colors enabled:hover:bg-muted/30 enabled:cursor-pointer disabled:cursor-default"
      onClick={() => setExpanded((value) => !value)}
      // A shaded row keeps its title focusable, so keyboard and screen reader
      // users can reach the reason it does not apply.
      disabled={!expandable && !notApplicable}
      aria-expanded={expandable ? expanded : undefined}
    >
      {selectable ? null : (
        <MinusCircle className="h-3.5 w-3.5 text-muted-foreground/50 flex-shrink-0" />
      )}
      <span className="flex-1 min-w-0 truncate text-sm text-muted-foreground">
        {entry.title}
      </span>
      {tag}
      {entry.note && (
        <span className="flex-shrink-0 text-xs text-muted-foreground/70">
          {entry.note}
        </span>
      )}
      {expandable &&
        (expanded ? (
          <ChevronDown className="h-3 w-3 text-muted-foreground flex-shrink-0" />
        ) : (
          <ChevronRight className="h-3 w-3 text-muted-foreground flex-shrink-0" />
        ))}
    </button>
  );

  return (
    <div className="border-b border-border/30 last:border-0">
      <div
        className={cn(
          "flex items-center gap-2 px-1",
          notApplicable && "opacity-50",
        )}
      >
        {selectable ? (
          // A 24px target around the box: the label passes its clicks on.
          <label className="flex size-6 shrink-0 cursor-pointer items-center justify-center has-[:disabled]:cursor-default">
            <Checkbox
              checked={selected}
              disabled={!onSelectedChange}
              onCheckedChange={(value) => onSelectedChange?.(value === true)}
              aria-label={`Run ${entry.title}`}
            />
          </label>
        ) : null}
        {notApplicable ? (
          <Tooltip>
            <TooltipTrigger asChild>{title}</TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-xs">
              {notApplicable}
            </TooltipContent>
          </Tooltip>
        ) : (
          title
        )}
      </div>
      <Collapse open={expanded && Boolean(entry.description)}>
        <div className="px-6 pb-2 text-sm text-muted-foreground whitespace-pre-wrap break-words">
          {entry.description}
          {sourceUrl ? (
            <>
              {" "}
              <SourceLink href={sourceUrl} checkTitle={entry.title} />
            </>
          ) : null}
        </div>
      </Collapse>
      {extra ? (
        <Collapse open={expanded}>
          <div className="pr-1 pb-2 pl-8">{extra}</div>
        </Collapse>
      ) : null}
    </div>
  );
}

/**
 * A suite's checks as a gray list: before a run ("not run yet") and for a
 * suite that did not apply, so the reader can still see what it covers.
 */
export function CatalogList({
  catalog,
  note = ".",
  heading,
  isSelected,
  isLocked,
  onSelectedChange,
  renderExtra,
  renderTag,
  notApplicableReason,
}: {
  catalog: CatalogEntry[];
  /** The rest of the line after "N checks in this suite", punctuation included. */
  note?: string;
  /** Replaces that line, for a list that is not the suite's checks. */
  heading?: string;
  /** What a row shows under it, given whether it is open; see `CatalogRow`'s children. */
  renderExtra?: (entry: CatalogEntry, opened: boolean) => ReactNode;
  /** What a row shows after its title; see `CatalogRow`'s tag. */
  renderTag?: (entry: CatalogEntry) => ReactNode;
  /** Why a row's check does not apply; see `CatalogRow`'s notApplicable. */
  notApplicableReason?: (entry: CatalogEntry) => string | undefined;
  /**
   * Each row carries a checkbox showing whether it runs; with
   * `onSelectedChange` too, the user picks rows one by one.
   */
  isSelected?: (id: string) => boolean;
  /** A row whose checkbox the user cannot change, e.g. one missing its input. */
  isLocked?: (id: string) => boolean;
  onSelectedChange?: (id: string, selected: boolean) => void;
}) {
  return (
    <div className="pl-7">
      <div className="py-1 text-xs text-muted-foreground">
        {heading ?? `${catalog.length} checks in this suite${note}`}
      </div>
      {catalog.map((entry) => (
        <CatalogRow
          key={entry.id}
          entry={entry}
          {...(isSelected ? { selected: isSelected(entry.id) } : {})}
          {...(isSelected && onSelectedChange && !isLocked?.(entry.id)
            ? {
                onSelectedChange: (selected: boolean) =>
                  onSelectedChange(entry.id, selected),
              }
            : {})}
          tag={renderTag?.(entry)}
          notApplicable={notApplicableReason?.(entry)}
        >
          {renderExtra
            ? (opened: boolean) => renderExtra(entry, opened)
            : undefined}
        </CatalogRow>
      ))}
    </div>
  );
}
