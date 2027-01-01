import {
  AlignLeft,
  Code2,
  Hammer,
  Info,
  ClipboardCheck,
  ListChecks,
  MessageSquare,
  Monitor,
} from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import { cn } from "@/lib/utils";
import { track } from "@/lib/analytics";

export type TraceViewMode = "timeline" | "chat" | "raw" | "tools";
export type TraceViewModeTabsAppearance = "default" | "segment" | "result";

/**
 * Mode switcher for {@link TraceViewer} — shared with compare playground so Runs / CI / compare
 * use identical controls.
 *
 * The eval-only "App" tab (PR 7) and "Steps" tab (step-aligned replay) are
 * intentionally NOT part of `TraceViewMode`: the chat / playground / compare
 * surfaces that reuse this switcher never show them, so each rides its own
 * `*Active` / `onSelect*` props instead of widening the shared union (which
 * every consumer's narrower state would then have to guard).
 */
export function TraceViewModeTabs({
  mode,
  onModeChange,
  showToolsTab,
  viewHints,
  showStepsTab = false,
  stepsActive = false,
  onSelectSteps,
  showScorecardTab = false,
  scorecardActive = false,
  onSelectScorecard,
  showBrowserTab = false,
  browserActive = false,
  onSelectBrowser,
  layout = "default",
  appearance = "default",
  className,
}: {
  mode: TraceViewMode;
  onModeChange: (mode: TraceViewMode) => void;
  showToolsTab: boolean;
  viewHints?: { timeline: string; raw: string };
  /** Show the step-aligned "Steps" tab when the case is authored as steps
   *  (interact/assert) — the replay mirror of the left-pane step list. */
  showStepsTab?: boolean;
  /** Show the "Scorecard" tab — the authored scorers with this trial's result
   *  beside each. Rides its own props for the same reason Steps does. */
  showScorecardTab?: boolean;
  scorecardActive?: boolean;
  onSelectScorecard?: () => void;
  /** Highlight the Steps tab (its active mode lives outside the shared
   *  `TraceViewMode` union, in the trace viewer's local state). */
  stepsActive?: boolean;
  /** Fired when the Steps tab is selected. */
  onSelectSteps?: () => void;
  /** Show the "Replay" tab when the run has browser-rendered MCP App artifacts
   *  (render observations, Computer Use steps, or a replay video). */
  showBrowserTab?: boolean;
  /** Highlight the Replay tab (the active mode lives outside the shared
   *  `TraceViewMode` union, in the trace viewer's local state). */
  browserActive?: boolean;
  /** Fired when the Replay tab is selected. */
  onSelectBrowser?: () => void;
  /** `fullWidth`: equal-width segments across the container (e.g. chat trace header). */
  layout?: "default" | "fullWidth";
  /** `segment`: dense preview header; `result`: full iteration report tabs. */
  appearance?: TraceViewModeTabsAppearance;
  className?: string;
}) {
  const fullWidth = layout === "fullWidth";
  const segment = appearance === "segment";
  const resultTabs = appearance === "result";
  const iconClassName = cn(
    "shrink-0",
    resultTabs ? "h-5 w-5" : "h-3 w-3",
  );
  // When the App or Steps tab is active no standard tab is highlighted.
  const standardActive = (m: TraceViewMode) =>
    !browserActive && !stepsActive && !scorecardActive && mode === m;
  const selectedProps = (active: boolean) =>
    resultTabs ? { "aria-pressed": active } : {};

  const handleModeChange = (nextMode: TraceViewMode) => {
    track("trace_view_mode_changed", {
      location: "trace_view_mode_tabs",
      mode: nextMode,
    });
    onModeChange(nextMode);
  };

  const tabClass = (active: boolean) =>
    cn(
      "inline-flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors",
      !fullWidth && "shrink-0",
      resultTabs && "min-h-12 gap-3 rounded-lg px-4 py-2 text-base",
      resultTabs &&
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
      fullWidth && "min-h-8 flex-1 basis-0 justify-center",
      resultTabs
        ? active
          ? "border border-border bg-muted/50 font-medium text-foreground"
          : "border border-transparent text-muted-foreground hover:bg-muted/40 hover:text-foreground"
        : segment
        ? active
          ? "bg-background font-medium text-foreground ring-1 ring-inset ring-border/60"
          : "text-muted-foreground hover:bg-background/50 hover:text-foreground"
        : active
        ? "bg-accent font-medium text-accent-foreground"
        : "text-muted-foreground hover:text-foreground"
    );

  const stepsTab = showStepsTab ? (
    <button
      key="steps"
      type="button"
      {...selectedProps(stepsActive)}
      onClick={() => {
        track("trace_view_mode_changed", {
          location: "trace_view_mode_tabs",
          mode: "steps",
        });
        onSelectSteps?.();
      }}
      className={tabClass(stepsActive)}
      title="Step-by-step replay (mirrors the authored steps)"
      data-testid="trace-viewer-steps-tab"
    >
      <ListChecks className={iconClassName} />
      <span className="truncate">Steps</span>
    </button>
  ) : null;
  const scorecardTab = showScorecardTab ? (
    <button
      key="scorecard"
      type="button"
      {...selectedProps(scorecardActive)}
      onClick={() => {
        track("trace_view_mode_changed", {
          location: "trace_view_mode_tabs",
          mode: "scorecard",
        });
        onSelectScorecard?.();
      }}
      className={tabClass(scorecardActive)}
      title="Every evaluator this case carries, and what happened to it"
      data-testid="trace-viewer-scorecard-tab"
    >
      <ClipboardCheck className={iconClassName} />
      <span className="truncate">Scorecard</span>
    </button>
  ) : null;
  const chatTab = (
    <button
      key="chat"
      type="button"
      {...selectedProps(standardActive("chat"))}
      onClick={() => handleModeChange("chat")}
      className={tabClass(standardActive("chat"))}
      title="Chat view"
    >
      <MessageSquare className={iconClassName} />
      <span className="truncate">Chat</span>
    </button>
  );
  const toolsTab = showToolsTab ? (
    <button
      key="tools"
      type="button"
      {...selectedProps(standardActive("tools"))}
      onClick={() => handleModeChange("tools")}
      className={tabClass(standardActive("tools"))}
      title="Expected vs actual tool calls"
      data-testid="trace-viewer-tools-tab"
    >
      <Hammer className={iconClassName} />
      <span className="truncate">Tool Calls</span>
    </button>
  ) : null;
  const withHint = (mode: "timeline" | "raw", button: React.ReactElement) =>
    viewHints ? (
      <Tooltip key={mode}>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent variant="muted" side="bottom" sideOffset={4}>
          {viewHints[mode]}
        </TooltipContent>
      </Tooltip>
    ) : (
      button
    );
  const timelineButton = (
    <button
      key="timeline"
      type="button"
      {...selectedProps(standardActive("timeline"))}
      onClick={() => handleModeChange("timeline")}
      className={tabClass(standardActive("timeline"))}
      title={viewHints ? undefined : "Trace"}
    >
      <AlignLeft className={iconClassName} />
      <span className="truncate">Trace</span>
      {viewHints && (
        <Info aria-hidden="true" className="size-3 shrink-0 opacity-70" />
      )}
    </button>
  );
  const timelineTab = withHint("timeline", timelineButton);
  const browserTab = showBrowserTab ? (
    <button
      key="browser"
      type="button"
      {...selectedProps(browserActive)}
      onClick={() => {
        track("trace_view_mode_changed", {
          location: "trace_view_mode_tabs",
          mode: "browser",
        });
        onSelectBrowser?.();
      }}
      className={tabClass(browserActive)}
      title="Replay the recorded app interactions with video, a filmstrip, and render checks"
      data-testid="trace-viewer-browser-tab"
    >
      <Monitor className={iconClassName} />
      <span className="truncate">Replay</span>
    </button>
  ) : null;
  const rawButton = (
    <button
      key="raw"
      type="button"
      {...selectedProps(standardActive("raw"))}
      onClick={() => handleModeChange("raw")}
      className={tabClass(standardActive("raw"))}
      title={viewHints ? undefined : "Raw JSON"}
    >
      <Code2 className={iconClassName} />
      <span className="truncate">Raw</span>
      {viewHints && (
        <Info aria-hidden="true" className="size-3 shrink-0 opacity-70" />
      )}
    </button>
  );
  const rawTab = withHint("raw", rawButton);

  // Evals (default layout) lead with Steps (when present) then Chat — Steps is
  // the step-aligned replay default for authored-step cases. Chat / playground /
  // compare surfaces (fullWidth) never show Steps and lead with Chat (the
  // default-selected view), then Trace, then Raw (PUR-14) — all three are views
  // onto the same backend object. `chatTab` sits first in the array so Chat
  // leads even if a fullWidth consumer ever enables the Tool Calls tab; the
  // remaining tabs mirror the default layout's order minus Steps.
  // With a Scorecard, it leads and Steps moves after Trace: the scorecard
  // answers "did this case's scorers hold", which is the question, and Steps
  // answers "in what order did it run", which is the follow-up.
  const tabs = fullWidth
    ? [chatTab, toolsTab, timelineTab, browserTab, rawTab]
    : showScorecardTab
      ? [
          scorecardTab,
          chatTab,
          toolsTab,
          timelineTab,
          stepsTab,
          browserTab,
          rawTab,
        ]
      : [stepsTab, chatTab, toolsTab, timelineTab, browserTab, rawTab];

  return (
    <div
      role={resultTabs ? "group" : undefined}
      aria-label={resultTabs ? "Iteration result views" : undefined}
      className={cn(
        "flex items-center",
        resultTabs ? "gap-2 overflow-x-auto shrink-0" : "p-0.5",
        !resultTabs &&
          (segment
            ? "rounded-lg border border-border/50 bg-muted/30"
            : "rounded-md border border-border/40 bg-background"),
        fullWidth
          ? "w-full min-w-0 gap-0.5"
          : resultTabs
            ? "w-full min-w-0"
            : "min-w-0 max-w-full flex-wrap gap-0.5",
        className
      )}
    >
      {tabs}
    </div>
  );
}

/**
 * Full-width Trace / Chat / Raw strip used in {@link ChatTabV2} and compare cards —
 * matches `bg-background/80 … border-b` + `px-4 py-2.5` + {@link TraceViewModeTabs} `layout="fullWidth"`.
 *
 * The optional App tab rides the same out-of-union props as
 * {@link TraceViewModeTabs} (see the module doc): the Sessions viewer shows it
 * when a session carries browser-rendered MCP App artifacts; chat / compare
 * surfaces omit it.
 */
export function ChatTraceViewModeHeaderBar({
  mode,
  onModeChange,
  className,
  showBrowserTab = false,
  browserActive = false,
  onSelectBrowser,
}: {
  mode: TraceViewMode;
  onModeChange: (mode: TraceViewMode) => void;
  className?: string;
  showBrowserTab?: boolean;
  browserActive?: boolean;
  onSelectBrowser?: () => void;
}) {
  return (
    <div
      className={cn(
        "bg-background/80 backdrop-blur-sm border-b border-border shrink-0",
        className
      )}
    >
      <div className="px-4 py-2.5">
        <TraceViewModeTabs
          layout="fullWidth"
          appearance="segment"
          mode={mode}
          onModeChange={onModeChange}
          showToolsTab={false}
          showBrowserTab={showBrowserTab}
          browserActive={browserActive}
          onSelectBrowser={onSelectBrowser}
        />
      </div>
    </div>
  );
}
