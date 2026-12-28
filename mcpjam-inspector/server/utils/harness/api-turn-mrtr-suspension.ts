import type { HarnessAgent, HarnessAgentContinueTurnState } from "@ai-sdk/harness/agent";
import { canonicalDigest } from "@mcpjam/sdk/contract";
import { z } from "zod";
import {
  isMrtrSuspendedSignal,
  type MrtrSuspendedSignal,
} from "../mrtr-hosted-collector.js";
import type { ApiTurnMrtrCapture } from "../api-turn-mrtr-collector.js";
import type { HostExecutedMcpProjection } from "./host-executed-mcp-tools.js";
import { commitHarnessSessionState } from "./harness-session-state.js";

export function apiFormClaim(saved: HarnessApiInputResume | undefined) {
  if (!saved) return {};
  const { turnId, executionOwnerToken } = saved;
  return { apiInputResume: { turnId, executionOwnerToken } };
}

export function requireFormResumeState(isFormResume: boolean, state: unknown): boolean {
  if (isFormResume && !state) {
    throw new Error("The saved runtime could not deliver this form's tool result. Read the turn before retrying.");
  }
  return isFormResume;
}

export type HarnessApiInputResume = {
  turnId: string;
  executionOwnerToken: string;
  serverId: string;
  toolCallId: string;
  toolName: string;
  input: unknown;
  result: unknown;
};

export type PendingApiFormSuspension = {
  operation: ApiTurnInputOperation;
  pause: ApiTurnInputPause;
  continueState: HarnessAgentContinueTurnState;
};

export function beginApiFormSuspension(
  form: Omit<PendingApiFormSuspension, "continueState">,
  suspendTurn: () => Promise<HarnessAgentContinueTurnState>,
): () => Promise<PendingApiFormSuspension> {
  // Freeze the stream now. The SDK waits for the executing tool callback
  // before its suspension resolves, so the callback must return first.
  const pending = suspendTurn().then(
    (continueState) => ({ continueState }),
    (error: unknown) => ({ error }),
  );
  return async () => {
    const result = await pending;
    if ("error" in result) throw result.error;
    return { ...form, continueState: result.continueState };
  };
}

export type ApiTurnInputForm = {
  key: string;
  mode: "form";
  message: string;
  requestedSchema: unknown;
};

export type ApiTurnInputParkArgs = {
  continuationId: string;
  operationId: string;
  serverId: string;
  laneId: string;
  laneVersion: number;
  runtimeFingerprint: string;
  toolCallId: string;
  toolName: string;
  toolInputDigest: string;
  pendingInputRequests: ApiTurnInputForm[];
};

export type ApiTurnInputOperation = Pick<
  ApiTurnInputParkArgs,
  "continuationId" | "operationId" | "serverId"
>;

export type HarnessApiInputContext = {
  turnId: string;
  executionOwnerToken: string;
  hostId: string;
  hostConfigId: string;
  resumeRequestJson: string;
  capture: () => ApiTurnMrtrCapture[];
};

export type ApiTurnInputPause = Omit<
  HarnessApiInputContext, "capture"
> & Omit<ApiTurnInputParkArgs, "laneId" | "laneVersion" | "runtimeFingerprint">;

export type NativeMcpToolExecution = {
  toolCallId: string;
  toolName: string;
  input: unknown;
  inputDigest: string;
};

type MrtrSuspension = {
  signal: MrtrSuspendedSignal;
  execution: NativeMcpToolExecution;
};

export function createApiFormSuspension(
  context: HarnessApiInputContext | undefined,
  lifecycle: {
    isSuspending: () => boolean;
    suspendTurn: () => Promise<HarnessAgentContinueTurnState>;
  },
) {
  let pending: ReturnType<typeof beginApiFormSuspension> | undefined;
  const onMrtrSuspended = context && ((event: MrtrSuspension) => {
    if (lifecycle.isSuspending()) {
      throw new Error("This API turn cannot safely suspend more than one managed tool call.");
    }
    pending = beginApiFormSuspension(correlateApiForm(context, event), lifecycle.suspendTurn);
  });
  return {
    onMrtrSuspended,
    get pending() { return pending; },
  };
}

export function correlateApiForm(
  context: HarnessApiInputContext,
  { signal, execution }: MrtrSuspension,
) {
  const { capture, ...turn } = context;
  const { continuationId, operationId, inputRequests } = signal;
  const correlation = capture().find((entry) =>
    entry.continuationId === continuationId && entry.signal?.operationId === operationId);
  if (!operationId || !correlation?.event || !inputRequests?.length ||
      inputRequests.some((request) => request.mode !== "form")) {
    throw new Error("The managed form request could not be correlated safely.");
  }
  const operation = { continuationId, operationId, serverId: correlation.event.serverId };
  const pause: ApiTurnInputPause = {
    ...turn,
    ...operation,
    toolCallId: execution.toolCallId,
    toolName: execution.toolName,
    toolInputDigest: execution.inputDigest,
    pendingInputRequests: inputRequests.map(({ key, message, requestedSchema }) => ({
      key,
      mode: "form",
      message,
      requestedSchema,
    })),
  };
  return { operation, pause };
}

export function commitApiFormSuspension(
  { operation, pause, continueState }: PendingApiFormSuspension,
  args: Omit<Parameters<typeof commitHarnessSessionState>[0], "apiInputPause" | "resumeState">,
  encode: (state: HarnessAgentContinueTurnState & { mcpjamApiInputOperation: ApiTurnInputOperation }) => unknown,
) {
  return commitHarnessSessionState({
    ...args,
    apiInputPause: pause,
    resumeState: encode({ ...continueState, mcpjamApiInputOperation: operation }),
  });
}

export function isMatchingApiFormContinuation(
  state: unknown,
  saved: HarnessApiInputResume | undefined,
): boolean {
  if (!saved || !state || typeof state !== "object") return false;
  const checkpoint = state as Partial<HarnessAgentContinueTurnState> & {
    mcpjamApiInputOperation?: ApiTurnInputOperation;
  };
  return checkpoint.type === "continue-turn" &&
    checkpoint.mcpjamApiInputOperation?.serverId === saved.serverId &&
    checkpoint.pendingToolResults?.some(({ toolCallId, toolName }) =>
      toolCallId === saved.toolCallId && toolName === saved.toolName) === true;
}

export async function projectApiFormResult(
  saved: HarnessApiInputResume,
  projection: HostExecutedMcpProjection,
  rawResults: Map<string, unknown>,
  abortSignal: AbortSignal,
): Promise<Parameters<HarnessAgent["continueStream"]>[0]["toolResultContinuations"]> {
  if (!projection.projectResult ||
      projection.toolRegistry.get(saved.toolName)?.serverId !== saved.serverId) {
    throw new Error("The form's original tool is no longer available.");
  }
  const value = await projection.projectResult(saved.toolName, {
    toolCallId: saved.toolCallId,
    input: saved.input,
    output: saved.result,
    abortSignal,
  });
  rawResults.set(saved.toolCallId, saved.result);
  return [{
    type: "tool-result",
    toolCallId: saved.toolCallId,
    toolName: saved.toolName,
    output: { type: "json", value: z.json().parse(value) },
  }];
}

export function withApiTurnMrtrSuspension(args: {
  tool: unknown;
  toolName: string;
  onSuspend: (event: MrtrSuspension) => void;
}): unknown {
  const tool = args.tool as {
    execute?: (input: unknown, options: unknown) => unknown;
  };
  const execute = tool.execute?.bind(tool);
  if (!execute) return args.tool;

  return {
    ...tool,
    execute: async (input: unknown, options: unknown) => {
      const toolCallId = (options as { toolCallId?: unknown } | undefined)
        ?.toolCallId;
      if (typeof toolCallId !== "string" || !toolCallId) {
        return execute(input, options);
      }
      try {
        return await execute(input, options);
      } catch (error) {
        if (!isMrtrSuspendedSignal(error)) throw error;
        // The backend matches the canonical JSON digest in lowercase hex.
        const inputDigest = canonicalDigest(input);
        const execution = { toolCallId, toolName: args.toolName, input, inputDigest };
        args.onSuspend({ signal: error, execution });
        return undefined;
      }
    },
  };
}
