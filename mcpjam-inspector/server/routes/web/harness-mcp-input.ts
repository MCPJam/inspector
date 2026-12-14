import { AsyncLocalStorage } from "node:async_hooks";
import type { ElicitationCallback, MrtrInputCollector } from "@mcpjam/sdk";
import { ELICITATION_TIMEOUT_EXTENSION_MS } from "../../config.js";
import { HostedElicitationBridge } from "./hosted-elicitation.js";
import { getConvexBearerForDelegation } from "../../utils/v1-convex-token.js";
import {
  createHarnessInputHost,
  harnessElicitationModes,
} from "../../utils/harness/input-host.js";

const requestInputSignal = new AsyncLocalStorage<AbortSignal | undefined>();

/** Scope the active `tools/call` abort signal so cached turn managers bind each form to its live request. */
export function withHarnessMcpInputSignal<T>(
  signal: AbortSignal | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  return requestInputSignal.run(signal, fn);
}

export interface HarnessMcpInput {
  elicitationCallback: ElicitationCallback;
  mrtrInputCollectorForServer: (serverId: string) => MrtrInputCollector | undefined;
  elicitationTimeoutExtensionMs: number;
  setServerNames: (names: Record<string, string> | undefined) => void;
  dispose: () => Promise<void>;
}

/**
 * Interactive hosted Playground form/elicitation bridge for `/api/web/harness-mcp`.
 * Delivers pending requests via the actor-owned Convex chat query so the Playground UI
 * renders the dialog and resumes the same tool call across replicas.
 */
export async function createHarnessMcpInput(args: {
  chatSessionId?: string;
  capabilities: unknown;
  serverId: string;
  projectId: string;
  externalId: string;
  organizationId: string;
}): Promise<HarnessMcpInput | undefined> {
  if (!args.chatSessionId) return undefined;
  const modes = harnessElicitationModes(args.capabilities);
  if (!modes.length) return undefined;

  const turnAbort = new AbortController();
  const serverNamesById: Record<string, string> = {};
  const bridge = new HostedElicitationBridge({
    convexBearer: await getConvexBearerForDelegation(
      args.externalId,
      args.organizationId,
    ),
    projectId: args.projectId,
    chatSessionId: args.chatSessionId,
    serverNamesById,
    abortSignal: turnAbort.signal,
    delivery: "owned-chat-query",
  });

  const host = createHarnessInputHost({
    allowedServerIds: new Set([args.serverId]),
    modes,
    handle: (request, signal) => {
      const activeRequest = requestInputSignal.getStore();
      const combined = activeRequest
        ? AbortSignal.any([signal, activeRequest])
        : signal;
      return bridge.callback(request, combined);
    },
    signal: turnAbort.signal,
  });

  return {
    elicitationCallback: host.callback,
    mrtrInputCollectorForServer: (id) =>
      id === args.serverId ? host.collectMrtrForServer(id) : undefined,
    elicitationTimeoutExtensionMs: ELICITATION_TIMEOUT_EXTENSION_MS,
    setServerNames: (names) => {
      if (names) Object.assign(serverNamesById, names);
    },
    dispose: async () => {
      turnAbort.abort();
      await bridge.dispose();
    },
  };
}

export function harnessMcpInputOptions(input: HarnessMcpInput | undefined) {
  if (!input) return {};
  return {
    elicitationCallback: input.elicitationCallback,
    mrtrInputCollectorForServer: input.mrtrInputCollectorForServer,
    elicitationTimeoutExtensionMs: input.elicitationTimeoutExtensionMs,
  };
}
