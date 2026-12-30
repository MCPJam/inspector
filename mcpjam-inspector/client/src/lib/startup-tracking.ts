import { useEffect } from "react";
import { STARTUP_RECOVERY_DEADLINE_MS } from "@/shared/app-load-stall";
import { STRICT_COUNT_MAX } from "@/shared/posthog-project";
import { track } from "./analytics";
import type { DesktopMilestone } from "@/shared/desktop-operation";
import type { StartupStatus } from "./startup-status";

// Once per page load each. StrictMode remounts and reconnects re-run the
// effects below, and neither is a new launch or a new block.
let startedSent = false;
let readySeen = false;
// A first render can already be blocked or ready before the provider mounts.
// At most one block and one usability signal can precede the start task.
const beforeStart: Array<() => void> = [];
function afterStart(send: () => void): void {
  if (startedSent) send();
  else beforeStart.push(send);
}
let deadlineAtTracker: "elapsed" | "remaining" | undefined;
let firstBlock:
  | {
      stage: StartupStatus["stage"];
      trigger: "failure" | "deadline";
      guest_failure?: "manual" | "transient";
    }
  | undefined;

// Measure both events from navigation, clamping long-lived tabs to the
// largest count the strict relay will accept.
function elapsedMs(): number {
  return Math.min(
    typeof performance === "undefined" ? 0 : Math.round(performance.now()),
    STRICT_COUNT_MAX,
  );
}

/**
 * Count launches before any actor is known. `app_startup_started` goes out on
 * the first render inside `PostHogProvider`; `app_startup_blocked` goes out
 * the first time the recovery card replaces the spinner, with the stage it is
 * stuck on and whether a reported failure or the deadline put it there.
 * First usability is either app_startup_ready (direct) or
 * app_startup_recovered (after a block), never both on the same page.
 */
export function useStartupTracking(
  status: StartupStatus,
  userReady: boolean,
  authWait?: "provider_loading" | "convex_loading" | "unresolved",
  publicPage = false,
): void {
  useEffect(() => {
    if (startedSent || publicPage) return;
    // The clock starts at navigation. Sample the first tracker effect so a
    // delayed deadline callback cannot be mistaken for a late tracker start.
    if (!deadlineAtTracker && typeof performance !== "undefined") {
      deadlineAtTracker =
        performance.now() >= STARTUP_RECOVERY_DEADLINE_MS
          ? "elapsed"
          : "remaining";
    }
    // PostHogProvider calls posthog.init in its own effect, and React runs a
    // child's effects before its parent's: a capture from here would reach an
    // uninitialized client and be dropped. Send on the next task instead.
    const timer = setTimeout(() => {
      if (startedSent) return;
      startedSent = true;
      track("app_startup_started", { location: "app" });
      for (const send of beforeStart.splice(0)) send();
    }, 0);
    return () => clearTimeout(timer);
  }, [publicPage]);

  const { escalated, stage, failureKind } = status;
  useEffect(() => {
    // Once the app has been usable, a later failure is a broken session, not a
    // stuck launch: it must not count toward the blocked share.
    if (publicPage || readySeen) return;
    if (userReady) {
      readySeen = true;
      // The stage may have changed during a retry. Match the original
      // block without persisting or transmitting a launch identifier.
      const block = firstBlock;
      const ready = { location: "app", elapsed_ms: elapsedMs() };
      afterStart(() => {
        if (block) track("app_startup_recovered", { ...ready, ...block });
        else track("app_startup_ready", ready);
      });
      return;
    }
    if (!escalated || firstBlock) return;
    firstBlock = {
      stage,
      trigger: failureKind ? "failure" : "deadline",
      ...(stage === "app_load/guest_session_failed" &&
      (failureKind === "manual" || failureKind === "transient")
        ? { guest_failure: failureKind }
        : {}),
    };
    const blocked = {
      location: "app",
      ...firstBlock,
      ...(stage === "app_load/auth_pending" && !failureKind && authWait
        ? { auth_wait: authWait, deadline_at_tracker: deadlineAtTracker }
        : {}),
      elapsed_ms: elapsedMs(),
    };
    afterStart(() => track("app_startup_blocked", blocked));
  }, [userReady, escalated, stage, failureKind, authWait, publicPage]);
}

// The desktop heartbeat runs after these effects. It can repeat the same
// evidence after an IPC drop without inferring escalation from a slow stage.
export function desktopStartupMilestone(
  userReady: boolean,
): DesktopMilestone | undefined {
  const prior = readySeen && !userReady ? { prior_ready: true as const } : {};
  if (!firstBlock)
    return readySeen ? { outcome: "ready", ...prior } : undefined;
  return {
    outcome: readySeen ? "recovered" : "blocked",
    ...prior,
    startup_stage: firstBlock.stage,
    startup_trigger: firstBlock.trigger,
  };
}

/** Test seam: each test is its own page load. */
export function resetStartupTrackingForTests(): void {
  startedSent = false;
  beforeStart.length = 0;
  readySeen = false;
  firstBlock = undefined;
  deadlineAtTracker = undefined;
}
