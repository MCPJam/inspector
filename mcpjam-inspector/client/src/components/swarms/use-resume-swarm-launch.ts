/**
 * Resume launch's busy and error state for the swarm run page.
 *
 * Busy from the click until the request answers, and a second click while it
 * is in flight does nothing. A success needs no state of its own: the page
 * reads the launch live, so it shows `launching` again. A refusal is kept as
 * the message the notice shows; the next click clears it. A limit's refusal
 * opens the plan limit dialog, which is its answer, so the notice stays
 * silent about it, as Run again does.
 *
 * The state belongs to one swarm run: another swarm run's page starts idle.
 */
import { useCallback, useRef, useState } from "react";
import { LaunchSwarmRunError, resumeSwarmRun } from "@/lib/swarm-api";

/** The message when a refusal had none of its own. */
const TRY_AGAIN = "Try again.";

interface ResumeState {
  /** The swarm run the state is about. */
  key: string;
  resuming: boolean;
  error: string | null;
}

export function useResumeSwarmLaunch(
  projectId: string | null,
  swarmRunId: string | null,
) {
  const key = `${projectId}:${swarmRunId}`;
  const [state, setState] = useState<ResumeState>({
    key,
    resuming: false,
    error: null,
  });
  // A ref as well as state: a second click can land before the re-render
  // that disables the button.
  const inFlight = useRef<string | null>(null);

  const resume = useCallback(async () => {
    if (!projectId || !swarmRunId || inFlight.current === key) return;
    inFlight.current = key;
    const settle = (error: string | null) =>
      setState((current) =>
        current.key === key ? { key, resuming: false, error } : current,
      );
    setState({ key, resuming: true, error: null });
    try {
      await resumeSwarmRun({ projectId, swarmRunId });
      settle(null);
    } catch (reason) {
      const refused = reason instanceof LaunchSwarmRunError;
      settle(
        refused && reason.limitDialogRaised
          ? null
          : refused && reason.message
            ? reason.message
            : TRY_AGAIN,
      );
    } finally {
      if (inFlight.current === key) inFlight.current = null;
    }
  }, [key, projectId, swarmRunId]);

  const mine = state.key === key ? state : null;
  return {
    resume,
    resuming: mine?.resuming ?? false,
    error: mine?.error ?? null,
  };
}
