import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { redactSensitiveValue } from "@mcpjam/sdk";
import type { ToolSet } from "ai";
import { z } from "zod";
import { SYNTHETIC_SESSION_APPROVAL_DENIAL } from "@/shared/tool-approval";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import type { BrowserSessionContext } from "../browser-session-context";
import { withNativeMcpApprovalDriver } from "../../utils/harness/scoped-native-approval";
import { activeAgentStepDecider } from "./agent-step/decisions";

const authoredApprovals = z.array(z.strictObject({
  serverId: z.string().min(1).max(256),
  tool: z.string().min(1).max(256),
  arguments: z.record(z.string(), z.unknown()),
  action: z.enum(["approve", "deny"]),
})).max(20).refine((rules) => JSON.stringify(rules).length <= 24_000);

type ApprovalDriver = {
  serverIds: ReadonlySet<string>;
  requireToolApproval: boolean;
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

export class InvalidModelToolApprovalsError extends Error {
  constructor() {
    super("The case's saved model tool approvals are invalid.");
  }
}

export function withModelToolApprovals<T>(options: {
  rules: unknown;
  selectedServerIds: readonly string[];
  requireToolApproval: boolean;
  browser: Pick<BrowserSessionContext, "performClientAction">;
  onDecision?: (span: EvalTraceSpan) => void;
}, run: () => T): T {
  if (options.rules === undefined) return run();
  const parsed = authoredApprovals.safeParse(options.rules);
  if (!parsed.success) throw new InvalidModelToolApprovalsError();
  const requests = new Set<string>();
  const consumed = new Set<number>();
  const started = Date.now();
  const driver: ApprovalDriver = {
    serverIds: new Set(options.selectedServerIds),
    requireToolApproval: options.requireToolApproval,
    async ask({ serverId, toolName, invocationId, input, signal, promptIndex }) {
      signal?.throwIfAborted();
      if (!invocationId || requests.has(invocationId) || requests.size >= 120) return false;
      requests.add(invocationId);
      const matches = parsed.data.flatMap((rule, index) =>
        rule.serverId === serverId && rule.tool === toolName && isDeepStrictEqual(rule.arguments, input)
          ? [index]
          : [],
      );
      const matchingIndex = matches.length === 1 ? matches[0] : undefined;
      const rule = matchingIndex !== undefined && !consumed.has(matchingIndex)
        ? parsed.data[matchingIndex]
        : undefined;
      if (rule && matchingIndex !== undefined) consumed.add(matchingIndex);
      // A call no rule fits (not one past its rule) goes to the running agent step.
      const agent = matches.length === 0 ? activeAgentStepDecider() : undefined;

      const ms = Date.now() - started;
      const inspection = z.record(z.string(), z.unknown()).safeParse(input);
      const serialized = inspection.success ? JSON.stringify(inspection.data) : undefined;
      const inspectable = inspection.success && serialized !== undefined &&
        serialized.length <= 5000 && serialized === JSON.stringify(redactSensitiveValue(inspection.data));
      let approved = false;
      let displayed = false;
      const id = randomUUID();
      if (inspectable) {
        try {
          const expected = agent?.canApprove
            ? await agent.approve({ serverId, toolName, invocationId, input: inspection.data, signal })
            : rule?.action === "approve";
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
      options.onDecision?.({
        id,
        name: agent?.canApprove
          ? `Agent step ${approved ? "approved" : "denied"} the call`
          : approved ? "Saved client approval granted" : "Saved client approval denied",
        category: "step",
        promptIndex,
        serverId,
        status: displayed ? "ok" : "error",
        startMs: ms,
        endMs: Date.now() - started,
      });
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
        (!driver.requireToolApproval && tool.needsApproval !== true)) return [name, tool];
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
