import { RecordedPluginWorkspace } from "@/components/plugin-workspace/PluginWorkspaceReplay";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  MonitorOff,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { ArtifactImage } from "@/components/ui/artifact-image";
import type {
  EvalTraceBrowserInteractionStepView,
  EvalTraceWidgetRenderObservationView,
  EvalTraceWidgetRenderStatus,
} from "@/shared/eval-trace";
import {
  BrowserStepFilmstrip,
  replayVideoUrl,
  type ReplayVideoMeta,
} from "./browser-step-replay";

/**
 * The "Replay" view — everything the headless-Chromium harness recorded that is
 * not recoverable elsewhere, for any surface that ran one (eval iterations, a
 * swarm session, a shared usage thread):
 *   - the synchronized filmstrip: the `.webm` player, one frame per interaction
 *     step, and the selected step's detail, all on one cursor
 *     (`browser-step-replay.tsx`).
 *   - widgetRenderObservations: one status card per MCP App (the LATEST render
 *     outcome — the backend upserts per toolCallId), with a screenshot.
 *
 * The per-step timeline also appears on the Trace tab as `Interact · …` spans
 * from the same `browserInteractionSteps` source; both render each step through
 * the shared `BrowserStepDetail`, so they can't drift.
 */

type Tone = "success" | "warning" | "danger" | "neutral";

const TONE_CLASS: Record<Tone, string> = {
  success: "border-success/30 bg-success/10 text-success",
  warning: "border-warning/30 bg-warning/10 text-warning",
  danger: "border-destructive/30 bg-destructive/10 text-destructive",
  neutral: "border-border/50 bg-muted/40 text-muted-foreground",
};

const STATUS_META: Record<
  EvalTraceWidgetRenderStatus,
  { label: string; tone: Tone; Icon: LucideIcon }
> = {
  rendered: { label: "Rendered", tone: "success", Icon: CheckCircle2 },
  blank_screenshot: {
    label: "Blank screenshot",
    tone: "warning",
    Icon: AlertTriangle,
  },
  bridge_timeout: { label: "Bridge timeout", tone: "warning", Icon: Clock },
  no_ui_resource: { label: "No UI resource", tone: "neutral", Icon: Ban },
  resource_read_failed: {
    label: "Resource read failed",
    tone: "danger",
    Icon: XCircle,
  },
  mount_failed: { label: "Mount failed", tone: "danger", Icon: XCircle },
  render_error: { label: "Render error", tone: "danger", Icon: XCircle },
  screenshot_failed: {
    label: "Screenshot failed",
    tone: "danger",
    Icon: XCircle,
  },
  browser_unavailable: {
    label: "Browser unavailable",
    tone: "neutral",
    Icon: MonitorOff,
  },
};

// Plain-language "why did it fail?" copy shown under the badge. `rendered` needs
// no explanation; `render_error` prefers the first console error when present.
const STATUS_DESCRIPTION: Record<
  EvalTraceWidgetRenderStatus,
  string | undefined
> = {
  rendered: undefined,
  bridge_timeout:
    "Couldn't connect to the app. The bridge handshake timed out. Try running it again.",
  blank_screenshot: "The app rendered a blank view. Check the console for errors.",
  mount_failed: "Failed to mount the app in the browser.",
  render_error: "Render error during mount.",
  resource_read_failed: "Couldn't fetch the app HTML.",
  no_ui_resource: "No app HTML in the tool response.",
  screenshot_failed: "Rendered, but screenshot capture failed.",
  browser_unavailable: "Browser sandbox unavailable (Chromium not installed).",
};

function statusDescription(
  observation: EvalTraceWidgetRenderObservationView,
): string | undefined {
  if (observation.status === "render_error") {
    return observation.consoleErrors?.[0] ?? STATUS_DESCRIPTION.render_error;
  }
  return STATUS_DESCRIPTION[observation.status];
}

function Badge({
  tone,
  className,
  children,
}: {
  tone: Tone;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium",
        TONE_CLASS[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

function Screenshot({ url, alt }: { url?: string | null; alt: string }) {
  if (!url) {
    return (
      <div className="flex h-24 w-full items-center justify-center rounded-md border border-dashed border-border/50 bg-muted/20 text-[11px] text-muted-foreground">
        No screenshot
      </div>
    );
  }
  return (
    <ArtifactImage
      src={url}
      alt={alt}
      loading="lazy"
      className="max-h-64 w-full rounded-md border border-border/40 bg-background object-contain object-top"
    />
  );
}

/**
 * One MCP App's latest render outcome — status, timing, screenshot,
 * resource URI, and console errors. Exported so the predicate gate can render it
 * inline as the evidence behind a `widgetRendered` / `widgetRenderLatencyUnder`
 * / `widgetNoConsoleErrors` assertion (same per-widget data the assertion
 * grades on).
 */
export function RenderObservationCard({
  observation,
}: {
  observation: EvalTraceWidgetRenderObservationView;
}) {
  const meta = STATUS_META[observation.status] ?? {
    label: observation.status,
    tone: "neutral" as Tone,
    Icon: Ban,
  };
  const { Icon } = meta;
  const description = statusDescription(observation);
  return (
    <div
      className="flex flex-col gap-2 rounded-md border border-border/40 bg-muted/10 p-3"
      data-testid="render-observation-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-xs font-medium">
            {observation.toolName}
          </span>
          <Badge tone={meta.tone}>
            <Icon className="h-3 w-3" aria-hidden />
            {meta.label}
          </Badge>
        </div>
        <span className="text-[11px] text-muted-foreground">
          turn {observation.promptIndex + 1} · {observation.elapsedMs}ms
        </span>
      </div>

      {description ? (
        <p
          className="text-[11px] text-muted-foreground"
          data-testid="render-observation-description"
        >
          {description}
        </p>
      ) : null}

      {observation.pluginWorkspace ? (
        <RecordedPluginWorkspace
          recording={observation.pluginWorkspace}
          screenshotUrl={observation.screenshotUrl}
        />
      ) : (
        <Screenshot
          url={observation.screenshotUrl}
          alt={`${observation.toolName} render`}
        />
      )}

      {observation.resourceUri ? (
        <div className="truncate font-mono text-[11px] text-muted-foreground">
          {observation.resourceUri}
        </div>
      ) : null}

      {observation.consoleErrors && observation.consoleErrors.length > 0 ? (
        <details className="text-[11px]">
          <summary className="cursor-pointer text-destructive">
            {observation.consoleErrors.length} console error
            {observation.consoleErrors.length === 1 ? "" : "s"}
          </summary>
          <ul className="mt-1 flex flex-col gap-0.5 pl-3">
            {observation.consoleErrors.map((err, i) => (
              <li key={i} className="break-all font-mono text-muted-foreground">
                {err}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

export function BrowserArtifactsView({
  observations = [],
  steps = [],
  videoUrl = null,
  videoMeta = null,
  isRunning = false,
  className,
}: {
  observations?: EvalTraceWidgetRenderObservationView[];
  /**
   * Recorded interaction steps (Computer Use + scripted). Drive the synchronized
   * filmstrip, which is how the replay video becomes navigable — each step
   * carries its `videoOffsetMs`.
   */
  steps?: EvalTraceBrowserInteractionStepView[];
  /** Run replay video URL (a local `.webm`, or a hosted box's `.mp4`). */
  videoUrl?: string | null;
  /** What that recording says about itself, when it says anything. */
  videoMeta?: ReplayVideoMeta | null;
  /** True while the run is still going — a missing video isn't yet a loss. */
  isRunning?: boolean;
  className?: string;
}) {
  // A LIVE run with nothing captured yet is not a run without MCP Apps — it just
  // hasn't clicked anything yet. Fall through so the filmstrip can say
  // "Finalizing replay" instead of declaring the run empty.
  if (
    !isRunning &&
    observations.length === 0 &&
    steps.length === 0 &&
    !replayVideoUrl(videoUrl)
  ) {
    return (
      <div
        className="flex items-center justify-center rounded-md border border-dashed border-border/40 py-8 text-xs text-muted-foreground"
        data-testid="browser-artifacts-empty"
      >
        No MCP Apps in this run.
      </div>
    );
  }

  return (
    <div
      className={cn("flex min-h-0 flex-col gap-4 overflow-auto", className)}
      data-testid="browser-artifacts-view"
    >
      {/* Video + filmstrip + step detail, kept in sync. Shown whenever there is
          either a recording or steps to scrub through — a run with steps but no
          video still gets the filmstrip, and says why the player is missing. */}
      {isRunning || replayVideoUrl(videoUrl) || steps.length > 0 ? (
        <BrowserStepFilmstrip
          steps={steps}
          videoUrl={videoUrl}
          videoMeta={videoMeta}
          isRunning={isRunning}
        />
      ) : null}
      {observations.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Render check
            <span className="ml-1.5 font-normal normal-case text-muted-foreground/70">
              screenshot and status for each MCP App the agent invoked
            </span>
          </h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {observations.map((obs) => (
              <RenderObservationCard
                key={`${obs.toolCallId}-${obs.ts}`}
                observation={obs}
              />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
