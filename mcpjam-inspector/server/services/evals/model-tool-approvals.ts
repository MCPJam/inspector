import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { redactSensitiveValue } from "@mcpjam/sdk";
import { createToolApprovalLedger, toolApprovalsSchema } from "@mcpjam/sdk/contract";
import type { ToolSet } from "ai";
import { z } from "zod";
import { SYNTHETIC_SESSION_APPROVAL_DENIAL } from "@/shared/tool-approval";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import type { BrowserSessionContext } from "../browser-session-context";
import type { ApprovalOffRecording, ClientDecisionLog } from "./client-decisions";
import { withNativeMcpApprovalDriver } from "../../utils/harness/scoped-native-approval";
import { activeAgentStepDecider } from "./agent-step/decisions";

type ApprovalDriver = {
  serverIds: ReadonlySet<string>;
  /** Whether a call to this tool asks for approval before it runs. */
  asks(serverId: string, toolName: string): boolean;
  ask(request: {
    serverId: string;
    toolName: string;
    invocationId: string;
    input: unknown;
    signal?: AbortSignal;
    promptIndex: number;
  }): Promise<boolean>;
};

const driverScope = new AsyncLocalStorage<ApprovalDriver | undefined>();

/** How the trace names a denial the recording didn't cover. */
const OFF_RECORDING_SPAN: Record<ApprovalOffRecording, string> = {
  "no-rule": "no rule fits this call",
  "over-cap": "past the rule's limit",
};

export class InvalidModelToolApprovalsError extends Error {
  constructor() {
    super("Couldn't run this case because its tool approval rules aren't valid. Fix the rules and run it again.");
  }
}

/**
 * Decides the calls the model makes to tools that need approval from the
 * case's `toolApprovals`, for one iteration: the first rule that fits the
 * call's tool, server and arguments decides it, until its `times` cap is used
 * up. A call no rule fits, or past the cap, is denied and marked as leaving
 * the recording. A case without the field keeps today's behaviour.
 */
export function withModelToolApprovals<T>(options: {
  rules: unknown;
  selectedServerIds: readonly string[];
  /** The suite's name for a connection's server; a rule's `server` matches it. */
  serverName: (serverId: string) => string | undefined;
  requireToolApproval: boolean;
  browser: Pick<BrowserSessionContext, "performClientAction">;
  onDecision?: (span: EvalTraceSpan) => void;
  decisions?: ClientDecisionLog;
}, run: () => T): T {
  if (options.rules === undefined) return run();
  const parsed = toolApprovalsSchema.safeParse(options.rules);
  if (!parsed.success) throw new InvalidModelToolApprovalsError();
  const ledger = createToolApprovalLedger(parsed.data);
  const requests = new Set<string>();
  const started = Date.now();
  const driver: ApprovalDriver = {
    serverIds: new Set(options.selectedServerIds),
    // A rule is an approval the recording asked for, so its tool asks on any
    // client, as it did when it was recorded.
    asks: (serverId, toolName) =>
      options.requireToolApproval ||
      parsed.data.some((rule) =>
        rule.tool === toolName && (rule.server === undefined || rule.server === options.serverName(serverId))),
    async ask({ serverId, toolName, invocationId, input, signal, promptIndex }) {
      signal?.throwIfAborted();
      if (!invocationId || requests.has(invocationId) || requests.size >= 120) return false;
      requests.add(invocationId);
      const server = options.serverName(serverId);
      const decision = ledger.decide({
        ...(server !== undefined && { server }),
        tool: toolName,
        arguments: input,
      });
      // A call no rule fits (not one past its rule's limit) goes to the
      // running agent step, which decides it only with `canApprove`.
      const agent = "reason" in decision && decision.reason === "no-rule"
        ? activeAgentStepDecider()
        : undefined;
      const byAgent = agent?.canApprove ? agent : undefined;

      const askedAt = Date.now();
      const ms = askedAt - started;
      const inspection = z.record(z.string(), z.unknown()).safeParse(input);
      const serialized = inspection.success ? JSON.stringify(inspection.data) : undefined;
      const inspectable = inspection.success && serialized !== undefined &&
        serialized.length <= 5000 && serialized === JSON.stringify(redactSensitiveValue(inspection.data));
      let approved = false;
      let displayed = false;
      const id = randomUUID();
      if (inspectable) {
        try {
          const expected = byAgent
            ? await byAgent.approve({ serverId, toolName, invocationId, input: inspection.data, signal })
            : decision.action === "approve";
          await options.browser.performClientAction({
            control: { kind: "approval", requestId: id, toolName, input: inspection.data },
            expected,
          }, signal);
          signal?.throwIfAborted();
          displayed = true;
          approved = expected;
        } catch {
          // An unresolved or interrupted card cannot authorize tool execution.
          signal?.throwIfAborted();
        }
      }
      // The agent step deciding is part of the case, so it doesn't leave the recording.
      const offRecording = !byAgent && "reason" in decision ? decision.reason : undefined;
      options.onDecision?.({
        id,
        name: byAgent
          ? `Agent step ${approved ? "approved" : "denied"} the call`
          : approved
            ? "Saved client approval granted"
            : offRecording
              ? `Saved client approval denied, ${OFF_RECORDING_SPAN[offRecording]}`
              : "Saved client approval denied",
        category: "step",
        promptIndex,
        serverId,
        status: displayed ? "ok" : "error",
        startMs: ms,
        endMs: Date.now() - started,
      });
      options.decisions?.approval({
        ...(server !== undefined && { server }),
        tool: toolName,
        approved,
        ...(offRecording && { offRecording }),
      }, Date.now() - askedAt);
      return approved;
    },
  };
  return driverScope.run(driver, run);
}

/** The existing executor remains the owner of the call and its cancellation. */
export function bindEvalModelToolApprovals(tools: ToolSet, promptIndex: number): ToolSet {
  const driver = driverScope.getStore();
  if (!driver) return tools;
  return Object.fromEntries(Object.entries(tools).map(([name, tool]) => {
    const { _serverId: serverId, _mcpToolName } = tool as {
      _serverId?: string;
      _mcpToolName?: string;
    };
    // The connection manager keys its unqualified tool set by the MCP name.
    const toolName = _mcpToolName ?? name;
    const execute = tool.execute;
    // Keep the dynamic and built-in gates with their existing runtime owners.
    if (!serverId || !toolName || !driver.serverIds.has(serverId) || !execute ||
        typeof tool.needsApproval === "function" ||
        (!driver.asks(serverId, toolName) && tool.needsApproval !== true)) return [name, tool];
    const deniedCalls = new Set<string>();
    const project = tool.toModelOutput;
    return [name, {
      ...tool,
      needsApproval: false,
      ...(project && {
        toModelOutput: (options: Parameters<typeof project>[0]) =>
          deniedCalls.has(options.toolCallId)
            ? { type: "text", value: SYNTHETIC_SESSION_APPROVAL_DENIAL }
            : project(options),
      }),
      execute: async (input: unknown, execution: Parameters<typeof execute>[1]) => {
        const signal = execution.abortSignal;
        if (!await driver.ask({ serverId, toolName, invocationId: execution.toolCallId, input, signal, promptIndex })) {
          deniedCalls.add(execution.toolCallId);
          return { isError: true, content: [{ type: "text", text: SYNTHETIC_SESSION_APPROVAL_DENIAL }] };
        }
        signal?.throwIfAborted();
        return execute(input, execution);
      },
    }];
  }));
}

export function withEvalNativeModelApprovals<T>(promptIndex: number, run: () => T): T {
  const driver = driverScope.getStore();
  return withNativeMcpApprovalDriver(driver && ((request) =>
    driver.serverIds.has(request.serverId)
      ? driver.ask({ ...request, promptIndex })
      : Promise.resolve(false)), run);
}
