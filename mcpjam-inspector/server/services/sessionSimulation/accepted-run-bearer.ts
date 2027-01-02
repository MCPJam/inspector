import { finalizePendingAttempts } from "../swarm-agent.js";
import { logger } from "../../utils/logger.js";

type Run = { projectId: string; runId: string };
type Bearer = () => Promise<string>;
export type JourneyBearerFactory = (run: Run) => Promise<Bearer>;

/** A replay never reaches this point. Close a freshly created run if its execution grant is refused. */
export async function acceptedRunBearer(
  deps: { getRunBearer: Bearer; bindJourneyBearer?: JourneyBearerFactory },
  convexHttpUrl: string,
  run: Run,
): Promise<Bearer> {
  if (!deps.bindJourneyBearer) return deps.getRunBearer;
  try {
    return await deps.bindJourneyBearer(run);
  } catch (error) {
    try {
      await finalizePendingAttempts(convexHttpUrl, await deps.getRunBearer(), {
        ...run,
        terminalStatus: "failed",
        errorCode: "report_run_lease_unavailable",
        errorMessage:
          "Permission to start this evaluation was unavailable. Check the report before retrying.",
      });
    } catch {
      // If the finalizer is unreachable, the backend's stale-run sweep closes the run.
      logger.warn("[swarm-runs] could not finalize a refused report run", {
        runId: run.runId,
      });
    }
    throw error;
  }
}
