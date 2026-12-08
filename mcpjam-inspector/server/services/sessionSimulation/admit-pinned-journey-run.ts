import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";
import { logger } from "../../utils/logger.js";
import {
  finalizePendingAttempts,
  type CreateJourneyRunResult,
  type PinnedHostExecutionSpec,
} from "../swarm-agent.js";
import {
  readFrozenSwarmBudgets,
  UNREADABLE_SWARM_BUDGETS_CODE,
} from "./frozen-swarm-budgets.js";
import {
  missingSwarmPersonaApprovalPrerequisite,
  PERSONA_APPROVAL_UNAVAILABLE,
  requiresSwarmPersonaApprovals,
} from "./swarm-persona-approvals.js";

function needsPersonaApproval(host: PinnedHostExecutionSpec): boolean {
  try {
    return requiresSwarmPersonaApprovals(host);
  } catch (error) {
    // The runner reports malformed client settings on the affected target.
    logger.warn("[swarm-runs] could not check persona approvals for target", {
      hostId: host.hostId,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

export async function admitPinnedJourneyRun(
  { runId, projectId, snapshot }: CreateJourneyRunResult,
  convexHttpUrl: string,
  launchBearer: string,
  getBearer: () => Promise<string>,
) {
  async function refuse(code: string, message: string, reason?: string): Promise<never> {
    try {
      await finalizePendingAttempts(convexHttpUrl, await getBearer(), {
        projectId,
        runId,
        terminalStatus: "failed",
        errorCode: code,
        errorMessage: message,
      });
    } catch (error) {
      // The stale-run cron still closes the run if the finalizer is unreachable.
      logger.warn("[swarm-runs] could not close the refused run", {
        runId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    throw new WebRouteError(
      409,
      ErrorCode.CONFLICT,
      message,
      reason ? { code, reason } : undefined,
    );
  }

  const frozenBudgets = readFrozenSwarmBudgets(snapshot);
  if (!frozenBudgets.ok) {
    logger.warn("[swarm-runs] refused a launch with unreadable budgets", {
      runId,
      issues: frozenBudgets.issues,
    });
    return refuse(UNREADABLE_SWARM_BUDGETS_CODE, frozenBudgets.message);
  }
  const personaApprovalsAdmitted = snapshot.hosts.some(needsPersonaApproval);
  if (personaApprovalsAdmitted) {
    const missing = await missingSwarmPersonaApprovalPrerequisite(launchBearer);
    if (missing) {
      return refuse(PERSONA_APPROVAL_UNAVAILABLE, missing.message, missing.reason);
    }
  }
  return { budgets: frozenBudgets.budgets, personaApprovalsAdmitted };
}
