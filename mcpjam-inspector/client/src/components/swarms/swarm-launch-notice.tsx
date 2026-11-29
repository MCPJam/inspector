/**
 * The swarm run page's notice for a launch that stopped before every goal
 * started: how many goals did not start, why, and Resume launch for the
 * person who started the launch. It shows only while the launch is `stopped`
 * or `interrupted` with a goal left `not_started`. A launch still `launching`
 * shows in the live strip instead, and goals that failed already show as
 * issues on the page: Resume only starts goals that never started.
 *
 * One message in one box with its action beside it, so it reuses
 * `PreflightNotice`, the notice DESIGN.md names for that ("One message per
 * box"). The button matches the live strip's Stop run.
 */
import { Loader2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@mcpjam/design-system/cn";
import { PreflightNotice } from "@/components/evaluate/preflight-notice";
import type { SwarmRunLaunch } from "@/lib/swarm-run-view";
import {
  launchStopMessage,
  stopBlocksResume,
} from "./swarm-launch-notice-copy";

/** What the notice reads of `swarmRuns:getSwarmRun`'s `launch`. */
export type SwarmLaunchNoticeLaunch = Pick<
  SwarmRunLaunch,
  "state" | "stopReason" | "retryAfterAt" | "canResume"
> & { goals: ReadonlyArray<{ status: SwarmRunLaunch["goals"][number]["status"] }> };

export interface SwarmLaunchNoticeProps {
  /** `getSwarmRun`'s `launch`; null for a swarm run with no launch record. */
  launch: SwarmLaunchNoticeLaunch | null | undefined;
  onResume: () => void;
  /** The resume is in flight: the button is busy and takes no second click. */
  resuming: boolean;
  /**
   * Why the last resume was refused: the refusal's message, or "Try again."
   * when there was none. Null when the last resume was not refused.
   */
  resumeError: string | null;
  /** The clock the resume time is read against. Tests fix it. */
  now?: number;
  className?: string;
}

// Module-local: tests assert the copy with their own literals.
const NOT_LAUNCHER_LINE =
  "Only the person who started this launch can resume it.";
const RESUME_FAILED = "Couldn't resume the launch. Try again.";

/** Whether the page shows the notice for this launch. */
export function launchNoticeShown(launch: SwarmLaunchNoticeLaunch): boolean {
  return (
    (launch.state === "stopped" || launch.state === "interrupted") &&
    launch.goals.some((goal) => goal.status === "not_started")
  );
}

export function SwarmLaunchNotice({
  launch,
  onResume,
  resuming,
  resumeError,
  now = Date.now(),
  className,
}: SwarmLaunchNoticeProps) {
  if (!launch || !launchNoticeShown(launch)) return null;
  const total = launch.goals.length;
  const notStarted = launch.goals.filter(
    (goal) => goal.status === "not_started",
  ).length;
  const reason = launchStopMessage(launch, now);
  // Resume would only be refused again, and the reason says what to do.
  const resumable = !stopBlocksResume(launch.stopReason);
  // A refusal that repeats the reason above adds only that the resume failed, and to try again.
  const failure =
    resumeError === null
      ? null
      : resumeError === reason || resumeError === launch.stopReason?.message
        ? RESUME_FAILED
        : `Couldn't resume the launch. ${resumeError}`;
  return (
    <div
      role="status"
      data-testid="swarm-launch-notice"
      className={cn("min-w-0", className)}
    >
      <PreflightNotice
        className="text-sm"
        action={
          resumable && launch.canResume ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="shrink-0 rounded-lg"
              disabled={resuming}
              onClick={onResume}
              data-testid="swarm-launch-resume"
            >
              {resuming ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : null}
              Resume launch
            </Button>
          ) : undefined
        }
      >
        <p className="font-medium text-foreground">
          {notStarted} of {total} {total === 1 ? "goal" : "goals"} did not
          start
        </p>
        {reason ? <p className="text-foreground/80">{reason}</p> : null}
        {/* The reading foreground, not muted: muted text on the warning tint
            falls below AA, and this line is why there is no button. */}
        {resumable && !launch.canResume ? (
          <p className="text-foreground/80">{NOT_LAUNCHER_LINE}</p>
        ) : null}
        {failure ? (
          <p role="alert" className="text-destructive">
            {failure}
          </p>
        ) : null}
      </PreflightNotice>
    </div>
  );
}
