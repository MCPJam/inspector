import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { redactSensitiveValue } from "@mcpjam/sdk";
import { createToolApprovalLedger, toolApprovalsSchema, type ToolApprovalDecision } from "@mcpjam/sdk/contract";
import type { ToolSet } from "ai";
import { z } from "zod";
import { caseApprovalBlockedResult, RECORDED_APPROVAL_DENIAL, SYNTHETIC_SESSION_APPROVAL_DENIAL, type ClientDenial } from "@/shared/tool-approval";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import type { BrowserSessionContext } from "../browser-session-context";
import type { ApprovalOffRecording, ClientDecisionLog } from "./client-decisions";
import { activeAgentStepDecider } from "./agent-step/decisions";
import type { CaseToolScope } from "../../utils/harness/case-tool-decision";
import { emulatedCaseApprovalResult } from "../../utils/emulated-approval-trace";

type ApprovalDriver = {
  serverIds: ReadonlySet<string>;
  toolNames(serverId: string): readonly string[];
  proxyScope(serverId: string): Omit<CaseToolScope, "iterationId" | "attemptId"> | undefined;
  /** Whether a call to this tool asks for approval before it runs. */
  asks(serverId: string, toolName: string): boolean;
  ask(request: {
    serverId: string;
    toolName: string;
    invocationId: string;
    input: unknown;
    signal?: AbortSignal;
    promptIndex: number;
    agent?: ReturnType<typeof activeAgentStepDecider>;
    hostedDecision?: HostedDecision;
  }): Promise<ApprovalAnswer>;
};

/**
 * The client's answer to one call. `denied` is a denial the case decided, a
 * deny rule within its cap, so the run did what the recording did. `refused`
 * is any other denial: no rule fits, the rule's cap is used up, or the
 * decision couldn't be shown.
 */
type ApprovalAnswer = "approved" | ClientDenial;

const driverScope = new AsyncLocalStorage<ApprovalDriver | undefined>();
const turnApprovalScope = new AsyncLocalStorage<ReturnType<typeof caseApprovalForTurn>>();

type ApprovalRequest = Parameters<ApprovalDriver["ask"]>[0];
type HostedDecision = (
  request: Pick<ApprovalRequest, "serverId" | "toolName" | "invocationId" | "input" | "signal">,
  scope: Omit<CaseToolScope, "iterationId" | "attemptId">,
) => Promise<ToolApprovalDecision | undefined>;

function caseApprovalForTurn(driver: ApprovalDriver | undefined, promptIndex: number) {
  if (!driver) return undefined;
  const agent = activeAgentStepDecider();
  return {
    toolNames: (serverId: string) => driver.serverIds.has(serverId) ? driver.toolNames(serverId) : [],
    proxyScope: (serverId: string) => driver.serverIds.has(serverId) ? driver.proxyScope(serverId) : undefined,
    applies: (serverId: string, toolName: string, gated = false) =>
      driver.serverIds.has(serverId) && (gated || driver.asks(serverId, toolName)),
    decide: (request: Omit<ApprovalRequest, "promptIndex" | "agent">) =>
      driver.ask({ ...request, promptIndex, agent }),
  };
}

export function evalCaseApprovalForTurn() {
  return turnApprovalScope.getStore();
}

export type EvalCaseApprovalForTurn = NonNullable<ReturnType<typeof evalCaseApprovalForTurn>>;

type HostToolOptions = { toolCallId: string; abortSignal?: AbortSignal };

export function withEvalCaseHostToolApproval(
  tool: unknown,
  approval: EvalCaseApprovalForTurn,
  serverId: string,
  toolName: string,
  onClientDenial?: (toolCallId: string, decision: ClientDenial) => void,
): unknown {
  if (!tool || typeof tool !== "object" || !("execute" in tool)) return tool;
  const { execute } = tool;
  const declared = "needsApproval" in tool ? tool.needsApproval : undefined;
  if (typeof execute !== "function" || typeof declared === "function" ||
      !approval.applies(serverId, toolName, declared === true)) return tool;
  return {
    ...tool,
    needsApproval: false,
    async execute(input: unknown, options: HostToolOptions) {
      const answer = await approval.decide({
        serverId, toolName, input, invocationId: options.toolCallId, signal: options.abortSignal,
      });
      if (answer !== "approved") {
        onClientDenial?.(options.toolCallId, answer);
        return caseApprovalBlockedResult(answer);
      }
      options.abortSignal?.throwIfAborted();
      return execute.call(tool, input, options);
    },
  };
}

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
 * the recording. A case without the field keeps today's behaviour, unless an
 * agent step of its can approve on the card: its rules are then none, so the
 * calls the step is asked about reach it.
 */
export function withModelToolApprovals<T>(options: {
  rules: unknown;
  selectedServerIds: readonly string[];
  /** The suite's name for a connection's server; a rule's `server` matches it. */
  serverName: (serverId: string) => string | undefined;
  requireToolApproval: boolean;
  /**
   * Shows each decision on the client's approval card. Absent where the
   * workspace has no client interface to show one: the rule then decides the
   * call on its own, so a deny rule still keeps its tool from running.
   */
  browser: Pick<BrowserSessionContext, "performClientAction"> | undefined;
  onDecision?: (span: EvalTraceSpan) => void;
  decisions?: ClientDecisionLog;
  /** The case has an agent step with `canApprove`, which decides a call no rule fits. */
  agentCanApprove?: boolean;
}, run: () => T): T {
  // The agent decides on the card, so without one there is nothing to install.
  const agentDecides = options.agentCanApprove === true && options.browser !== undefined;
  if (options.rules === undefined && !agentDecides) return run();
  const parsed = toolApprovalsSchema.safeParse(options.rules ?? []);
  if (!parsed.success) throw new InvalidModelToolApprovalsError();
  const ledger = createToolApprovalLedger(parsed.data);
  const requests = new Set<string>();
  const started = Date.now();
  const driver: ApprovalDriver = {
    serverIds: new Set(options.selectedServerIds),
    proxyScope: (serverId) => {
      const serverName = options.serverName(serverId);
      const gatedTools = Array.from(
        new Set(
          parsed.data
            .filter(
              (rule) =>
                rule.server === undefined || rule.server === serverName,
            )
            .map((rule) => rule.tool),
        ),
      );
      if (!options.requireToolApproval && gatedTools.length === 0) {
        return undefined;
      }
      return {
        ...(serverName !== undefined ? { serverName } : {}),
        ...(gatedTools.length > 0 ? { gatedTools } : {}),
        requireToolApproval: options.requireToolApproval,
      };
    },
    toolNames: (serverId) => parsed.data
      .filter((rule) => rule.server === undefined || rule.server === options.serverName(serverId))
      .map((rule) => rule.tool),
    // A rule is an approval the recording asked for, so its tool asks on any
    // client, as it did when it was recorded.
    asks: (serverId, toolName) =>
      options.requireToolApproval ||
      parsed.data.some((rule) =>
        rule.tool === toolName && (rule.server === undefined || rule.server === options.serverName(serverId))),
    async ask({ serverId, toolName, invocationId, input, signal, promptIndex, agent = activeAgentStepDecider(), hostedDecision }) {
      signal?.throwIfAborted();
      if (!invocationId || requests.has(invocationId) || requests.size >= 120) return "refused";
      requests.add(invocationId);
      const server = options.serverName(serverId);
      const decision = hostedDecision ? await hostedDecision(
        { serverId, toolName, invocationId, input, signal },
        driver.proxyScope(serverId) ?? {
          ...(server !== undefined ? { serverName: server } : {}),
          requireToolApproval: true,
        },
      ) : ledger.decide({
        ...(server !== undefined && { server }),
        tool: toolName,
        arguments: input,
      });
      if (!decision) return "refused";
      // A call no rule fits (not one past its rule's limit) goes to the
      // running agent step, which decides it only with `canApprove`.
      // The agent decides on the card, so only where there is one.
      const byAgent = "reason" in decision && decision.reason === "no-rule" &&
        options.browser && agent?.canApprove ? agent : undefined;

      const askedAt = Date.now();
      const ms = askedAt - started;
      const inspection = z.record(z.string(), z.unknown()).safeParse(input);
      const serialized = inspection.success ? JSON.stringify(inspection.data) : undefined;
      const inspectable = inspection.success && serialized !== undefined &&
        serialized.length <= 5000 && serialized === JSON.stringify(redactSensitiveValue(inspection.data));
      let approved = false;
      // Whether the decision was taken: on the card, or by the rule alone
      // where there is no card to show.
      let decided = false;
      const id = randomUUID();
      if (!options.browser) {
        decided = true;
        approved = decision.action === "approve";
      } else if (inspectable) {
        try {
          const expected = byAgent
            ? await byAgent.approve({ serverId, toolName, invocationId, input: inspection.data, signal })
            : decision.action === "approve";
          await options.browser.performClientAction({
            control: { kind: "approval", requestId: id, toolName, input: inspection.data },
            expected,
          }, signal);
          signal?.throwIfAborted();
          decided = true;
          approved = expected;
        } catch {
          // An unresolved or interrupted card cannot authorize tool execution.
          signal?.throwIfAborted();
        }
      }
      // Only a decision taken leaves the recording. A card that never showed
      // is the client failing, which stays a failure the gates count, as an
      // Interact target that never appeared does. The agent step deciding is
      // part of the case, so it doesn't leave the recording either.
      const offRecording = !byAgent && decided && "reason" in decision ? decision.reason : undefined;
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
        status: decided ? "ok" : "error",
        startMs: ms,
        endMs: Date.now() - started,
      });
      options.decisions?.approval({
        ...(server !== undefined && { server }),
        tool: toolName,
        approved,
        ...(offRecording && { offRecording }),
      }, Date.now() - askedAt);
      if (approved) return "approved";
      // A deny rule's denial, or the agent step's, is the case's own decision.
      // A deny card that never showed is not: the client failed, so the call
      // fails as it would for an approval.
      const caseDenied = byAgent !== undefined || (decision.action === "deny" && !("reason" in decision));
      return decided && caseDenied ? "denied" : "refused";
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
    const denials = new Map<string, ClientDenial>();
    const project = tool.toModelOutput;
    return [name, {
      ...tool,
      needsApproval: false,
      ...(project && {
        toModelOutput: (options: Parameters<typeof project>[0]) => {
          const denial = denials.get(options.toolCallId);
          // The case's own denial reads as the Playground's: a call that
          // never ran.
          if (denial === "denied") return { type: "execution-denied" as const, reason: RECORDED_APPROVAL_DENIAL };
          if (denial === "refused") return { type: "text" as const, value: SYNTHETIC_SESSION_APPROVAL_DENIAL };
          return project(options);
        },
      }),
      execute: async (input: unknown, execution: Parameters<typeof execute>[1]) => {
        const signal = execution.abortSignal;
        const answer = await driver.ask({ serverId, toolName, invocationId: execution.toolCallId, input, signal, promptIndex });
        if (answer !== "approved") {
          denials.set(execution.toolCallId, answer);
          return emulatedCaseApprovalResult(answer);
        }
        signal?.throwIfAborted();
        return execute(input, execution);
      },
    }];
  }));
}

export function withEvalNativeModelApprovals<T>(promptIndex: number, run: () => T): T {
  return turnApprovalScope.run(caseApprovalForTurn(driverScope.getStore(), promptIndex), run);
}
