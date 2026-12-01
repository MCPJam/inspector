import type { SealedHarnessProxyPolicy } from "./harness-proxy-policy-seal.js";
import {
  verifyHarnessSessionHandle,
  type HarnessMcpProxyClaims,
} from "./harness-proxy-token.js";
import { authorizeSessionTurn } from "./proxy-turn.js";
import { sessionPolicyDigest } from "./session-mcp-config.js";
import { logHarnessAuthDiagnostic } from "./harness-auth-diagnostic.js";

const unauthorized = () =>
  Response.json({ error: "Unauthorized" }, { status: 401 });

/**
 * A session envelope proves who the lane belongs to, never that a turn is
 * running. Every request also needs the lane's live turn, the policy and
 * profile that turn bound for this server, and the session grant the turn's
 * box egress injects: an envelope from an older configuration never runs under
 * a newer turn, and a copy sent from outside the box reaches nothing.
 */
export async function authorizeSessionRequest(
  sealed: SealedHarnessProxyPolicy,
  serverId: string,
  boxGrant: string | undefined,
  requestStage: "session-auth" | "turn-recheck" = "session-auth",
): Promise<
  { claims: HarnessMcpProxyClaims; turnId: string; laneId: string } | Response
> {
  const handle = verifyHarnessSessionHandle(sealed.token, serverId);
  if (!handle) {
    logHarnessAuthDiagnostic({
      event: "authorization",
      requestStage,
      denialReason: "session-handle-invalid",
      currentGrantValid: null,
      turnRelation: "unknown",
    });
    return unauthorized();
  }
  if (!sealed.profile) {
    logHarnessAuthDiagnostic({
      event: "authorization",
      requestStage,
      denialReason: "session-profile-missing",
      currentGrantValid: null,
      turnRelation: "unknown",
    });
    return unauthorized();
  }
  if (!boxGrant) {
    logHarnessAuthDiagnostic({
      event: "authorization",
      requestStage,
      denialReason: "session-grant-missing",
      currentGrantValid: false,
      turnRelation: "unknown",
    });
    return unauthorized();
  }
  const turn = await authorizeSessionTurn({
    laneId: handle.laneId,
    userId: handle.userId,
    projectId: handle.projectId,
    serverId,
    boxGrant,
  });
  if (turn instanceof Response) {
    logHarnessAuthDiagnostic({
      event: "authorization",
      requestStage,
      denialReason:
        turn.status === 401
          ? "session-turn-denied"
          : "session-authority-unavailable",
      currentGrantValid: turn.status === 401 ? false : null,
      turnRelation: "unknown",
    });
    return turn;
  }
  if (
    turn.policyDigest !==
    sessionPolicyDigest(serverId, sealed.policy, sealed.profile)
  ) {
    logHarnessAuthDiagnostic({
      event: "authorization",
      requestStage,
      denialReason: "policy-mismatch",
      currentGrantValid: true,
      turnRelation: "unknown",
    });
    return unauthorized();
  }
  logHarnessAuthDiagnostic({
    event: "authorization",
    requestStage,
    denialReason: "none",
    currentGrantValid: true,
    turnRelation: "current",
  });
  return {
    claims: {
      userId: handle.userId,
      externalId: handle.externalId,
      orgId: handle.orgId,
      projectId: handle.projectId,
      serverId,
    },
    turnId: turn.turnId,
    laneId: handle.laneId,
  };
}

/** Re-check before dispatch and before answering: the turn must not have moved on. */
export async function sameSessionTurn(
  sealed: SealedHarnessProxyPolicy,
  serverId: string,
  boxGrant: string | undefined,
  turnId: string,
): Promise<Response | undefined> {
  const again = await authorizeSessionRequest(
    sealed,
    serverId,
    boxGrant,
    "turn-recheck",
  );
  if (again instanceof Response) return again;
  if (again.turnId === turnId) return undefined;
  logHarnessAuthDiagnostic({
    event: "authorization",
    requestStage: "turn-recheck",
    denialReason: "turn-advanced",
    currentGrantValid: true,
    turnRelation: "previous",
  });
  return unauthorized();
}
