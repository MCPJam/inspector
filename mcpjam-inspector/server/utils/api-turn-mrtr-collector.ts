import type { MCPClientManager, MrtrInputCollector } from "@mcpjam/sdk";
import type { MrtrInputRequiredEvent } from "@/shared/mrtr-continuation";
import { selectLocalMrtrSchema } from "../routes/mcp/local-mrtr-forms.js";
import {
  computeMrtrBindingFingerprint,
  createHostedMrtrCollector,
  deriveServerConfigDigest,
  isMrtrSuspendedSignal,
  resolveMrtrNegotiatedEra,
  type HostedMrtrCollectorDeps,
  type MrtrSuspendedSignal,
} from "./mrtr-hosted-collector.js";

export type ApiTurnMrtrCapture = {
  continuationId: string;
  event?: MrtrInputRequiredEvent;
  signal?: Pick<MrtrSuspendedSignal, "continuationId" | "operationId" | "round">;
};

export function createApiTurnMrtrRegistration(args: {
  enabled: boolean;
  bearer: string;
  projectId: string;
  chatSessionId: string;
  authPrincipal: string;
  manager: () => MCPClientManager | undefined;
  onCapture?: () => void;
  serverName?: (serverId: string) => string | undefined;
  mintId?: HostedMrtrCollectorDeps["mintId"];
  create?: HostedMrtrCollectorDeps["create"];
}) {
  const captures = new Map<string, ApiTurnMrtrCapture>();
  const mrtrInputCollectorForServer = (
    serverId: string,
  ): MrtrInputCollector | undefined => {
    if (!args.enabled) return undefined;
    return async (request) => {
      if (
        Object.values(request.inputRequests).some(
          (input) =>
            input.method !== "elicitation/create" || input.params.mode !== "form",
        )
      ) {
        throw new Error("This API turn only supports form-mode MRTR input.");
      }
      const manager = args.manager();
      if (!manager) throw new Error("MRTR collector invoked before connection completed");
      const negotiatedEra = () => resolveMrtrNegotiatedEra(manager, serverId);
      const bindingFingerprint = () => {
        const era = negotiatedEra();
        if (era !== "2026-07-28") {
          throw new Error("This runtime only supports managed form input for MCP 2026-07-28.");
        }
        return computeMrtrBindingFingerprint({
          serverId,
          negotiatedEra: era,
          serverConfigDigest: deriveServerConfigDigest(manager, serverId),
          authPrincipal: args.authPrincipal,
        });
      };
      const collect = createHostedMrtrCollector({
        bearer: args.bearer,
        projectId: args.projectId,
        chatSessionId: args.chatSessionId,
        serverId,
        ...(args.serverName?.(serverId)
          ? { serverName: args.serverName(serverId) }
          : {}),
        negotiatedEra,
        bindingFingerprint,
        selectFormSchema: selectLocalMrtrSchema,
        ...(args.create ? { create: args.create } : {}),
        ...(args.mintId ? { mintId: args.mintId } : {}),
        emit: (event) => {
          if (event.kind === "input_required") {
            const existing = captures.get(event.continuationId);
            captures.set(event.continuationId, {
              ...existing,
              continuationId: event.continuationId,
              event,
            });
          }
        },
      });
      try {
        return await collect(request);
      } catch (error) {
        if (isMrtrSuspendedSignal(error)) {
          const existing = captures.get(error.continuationId);
          captures.set(error.continuationId, {
            ...existing,
            continuationId: error.continuationId,
            signal: {
              continuationId: error.continuationId,
              ...(error.operationId ? { operationId: error.operationId } : {}),
              round: error.round,
            },
          });
          args.onCapture?.();
        }
        throw error;
      }
    };
  };

  return {
    mrtrInputCollectorForServer,
    mrtrInputOptionsForServer: () => ({
      extensionClaims: ["openai/elicitation"],
      selectFormSchema: selectLocalMrtrSchema,
    }),
    capture: () => [...captures.values()].map((entry) => ({ ...entry })),
  };
}
