/**
 * Resume launch's busy and error state for the swarm run page.
 *
 * Busy from the click until the request answers, and a second click while it
 * is in flight does nothing. A success needs no state of its own: the page
 * reads the launch live, so it shows `launching` again. A failure is kept as
 * the line the notice shows; the next click clears it. A limit's refusal
 * opens the plan limit dialog, which is its answer, so the notice stays
 * silent about it, as Run again does.
 *
 * The state belongs to one swarm run: another swarm run's page starts idle.
 */
import { useCallback, useRef, useState } from "react";
import { LaunchSwarmRunError, resumeSwarmRun } from "@/lib/swarm-api";

/**
 * What the notice says when a resume fails. A refusal's own words are not
 * shown: they are the server's, and the notice already says why the launch
 * stopped. The live launch shows whatever the refusal changed.
 */
const RESUME_FAILED = "Couldn't resume the launch. Try again.";

interface ResumeState {
  resuming: boolean;
  error: string | null;
}

const IDLE: ResumeState = { resuming: false, error: null };

// The detail page remounts on every run change. Its parent owns pending
// requests so returning to the same run cannot start a duplicate.
export function useResumeRequests() {
  const [states, setStates] = useState<Record<string, ResumeState>>({});
  // A ref as well as state: a second click can land before the re-render
  // that disables the button.
  const inFlight = useRef(new Set<string>());

  return { states, setStates, inFlight };
}

export function useResumeSwarmLaunch(
  projectId: string | null,
  swarmRunId: string | null,
  requests?: ReturnType<typeof useResumeRequests>,
) {
  const local = useResumeRequests();
  const { states, setStates, inFlight } = requests ?? local;
  const key = JSON.stringify([projectId, swarmRunId]);
  const resume = useCallback(async () => {
    if (!projectId || !swarmRunId || inFlight.current.has(key)) return;
    inFlight.current.add(key);
    const show = (state: ResumeState) =>
      setStates((current) => ({ ...current, [key]: state }));
    show({ resuming: true, error: null });
    try {
      await resumeSwarmRun({ projectId, swarmRunId });
      setStates((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    } catch (reason) {
      const refused = reason instanceof LaunchSwarmRunError;
      const answered = refused && reason.limitDialogRaised;
      show({ resuming: false, error: answered ? null : RESUME_FAILED });
    } finally {
      inFlight.current.delete(key);
    }
  }, [inFlight, key, projectId, setStates, swarmRunId]);

  return { resume, ...(states[key] ?? IDLE) };
}
