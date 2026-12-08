import { appliedToolApproval } from "@/shared/tool-approval";
import { isWebClientRuntimeId } from "@/shared/web-clients";
import {
  DEFAULT_BROWSER_HOST_CAPABILITIES,
  resolveBrowserHostCapabilities,
} from "../../utils/browser-host-capabilities.js";
import { resolveAgentLoop } from "../../utils/harness/agent-loop-dispatch.js";
import { sharedInterfaceEnabled } from "../../utils/shared-client-rollout.js";
import { hasSelectedMcpServersForAdmission } from "../evals/harness-admission.js";
import type { PinnedHostExecutionSpec } from "../swarm-agent.js";

export const PERSONA_APPROVAL_UNAVAILABLE = "persona_approval_unavailable";

export function requiresSwarmPersonaApprovals(host: PinnedHostExecutionSpec): boolean {
  return Boolean(
    appliedToolApproval("synthetic", host.requireToolApproval) &&
      hasSelectedMcpServersForAdmission(host) &&
      resolveAgentLoop(host).harnessId &&
      !isWebClientRuntimeId(host.agentLoop ?? host.harness) &&
      (resolveBrowserHostCapabilities(host) ?? DEFAULT_BROWSER_HOST_CAPABILITIES)
        .serverTools,
  );
}

export function personaClientActionsEnabled(): boolean {
  return process.env.MCPJAM_SWARM_PERSONA_CLIENT_ACTIONS?.trim().toLowerCase() === "true";
}

export async function missingSwarmPersonaApprovalPrerequisite(bearer: string) {
  if (!personaClientActionsEnabled()) {
    return {
      reason: "persona_client_actions_disabled",
      message: "Swarm persona actions are off, so this client cannot get tool approval. Ask your administrator to enable them, then launch again.",
    };
  }
  if (!(await sharedInterfaceEnabled(`Bearer ${bearer}`))) {
    return {
      reason: "shared_client_interface_unavailable",
      message: "The shared client interface is unavailable, so this client cannot get tool approval. Ask your administrator to enable it for your account, then launch again.",
    };
  }
  return undefined;
}
