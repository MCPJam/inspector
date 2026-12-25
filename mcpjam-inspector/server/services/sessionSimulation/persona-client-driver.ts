import type { ScriptedClientAction } from "../../utils/browser-harness/drive-client-control";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  createStrictElicitationContentValidator,
  redactSensitiveValue,
  type ElicitationCallback,
  type MCPClientManager,
  type MrtrInputCollector,
  type TaskInputHandlers,
} from "@mcpjam/sdk";
import {
  inputAnswerResult,
  inputAnswerSchema,
  type ClientActionReceipt,
} from "@mcpjam/sdk/contract";
import { z } from "zod";
import type { ToolSet } from "ai";
import { isWidgetToolBlocked } from "@mcpjam/sdk/widget-runtime";
import { personaDeniedCallResult, refusedCallResult } from "@/shared/tool-approval";
import type { ApprovalTiming } from "../../utils/harness/qa-native-approval.js";
import { emulatedPersonaApprovalResult } from "../../utils/emulated-approval-trace.js";
import { findCurrentTool } from "../../utils/browser-harness/current-tool.js";
import { SwarmPreferences, type ApprovalRoute, type PreferenceBinding } from "./swarm-preferences.js";
import type { ConnectionToolMetadata } from "@mcpjam/sdk";

type InputReply = ReturnType<typeof inputAnswerResult>;
export type PersonaClientRequest =
  | { kind: "question"; message: string; schema: unknown }
  | { kind: "approval"; tool: string; arguments: unknown };

type Question = {
  message: string;
  schema: unknown;
  mode?: "url" | "form";
  serverId?: string;
  toolName?: string;
};

type Invocation = { serverId: string; toolName: string; id?: string };

const replyOutcome = {
  accept: "accepted",
  decline: "declined",
  cancel: "cancelled",
} as const;
const approvalSchema = z
  .object({ action: z.enum(["approve", "deny"]) })
  .strict();
const validateContent = createStrictElicitationContentValidator();
const replyTimeoutMs = 30_000;

function unwrapPersonaJson(response: string): string {
  const exactFence = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i;
  const trimmed = response.trim();
  return exactFence.exec(trimmed)?.[1] ?? trimmed;
}

export type PersonaClientDriver = ReturnType<typeof createPersonaClientDriver>;

/** MCP tools with the host's ordinary approval switch use the simulated user.
 * Dynamic, native, and built-in approval policies keep their own gates. */
export function withPersonaToolApprovals(
  tools: ToolSet,
  selectedServerIds: readonly string[],
  driver: PersonaClientDriver,
  requireToolApproval = true,
): ToolSet {
  const selected = new Set(selectedServerIds);
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => {
      const serverId = "_serverId" in tool ? tool._serverId : undefined;
      const metadataToolName =
        "_mcpToolName" in tool ? tool._mcpToolName : undefined;
      const execute = tool.execute;
      if (
        typeof serverId !== "string" ||
        !serverId ||
        !selected.has(serverId) ||
        !execute
      ) {
        return [name, tool];
      }
      const toolName =
        typeof metadataToolName === "string" ? metadataToolName : name;
      const ask = requireToolApproval && tool.needsApproval === true;
      return [
        name,
        {
          ...tool,
          ...(ask ? { needsApproval: false } : {}),
          execute: async (
            input: unknown,
            options: Parameters<typeof execute>[1],
          ) => {
            if (
              ask && !(await driver.approve(
                toolName,
                serverId,
                options?.toolCallId,
                options?.abortSignal,
                input,
                { connectionForInput: (tool as ConnectionToolMetadata)._connectionForInput },
              ))
            ) {
              return emulatedPersonaApprovalResult(driver.deniedByPersona(options?.toolCallId));
            }
            options?.abortSignal?.throwIfAborted();
            return driver.withInvocation(
              { serverId, toolName, id: options?.toolCallId },
              () => execute(input, options),
            );
          },
        },
      ];
    }),
  );
}

export function createPersonaWidgetToolCallPolicy(options: {
  manager: Pick<MCPClientManager, "listTools">;
  selectedServerIds: readonly string[];
  driver?: PersonaClientDriver;
  blockModelOnlyCalls?: boolean;
  requireToolApproval: boolean;
  onApprovalUnanswered?: (tool: { serverId: string; toolName: string }) => void;
  turnSignal?: () => AbortSignal | undefined;
}) {
  const selected = new Set(options.selectedServerIds);

  return async (
    serverId: string,
    toolName: string,
    input: Record<string, unknown>,
    dispatch: (
      serverId: string,
      toolName: string,
      input: Record<string, unknown>,
    ) => Promise<unknown>,
    isCurrentView?: () => boolean,
    widgetId?: string,
  ): Promise<unknown> => {
    const signal = options.turnSignal?.();
    if (!selected.has(serverId)) return unavailableWidgetTool();
    signal?.throwIfAborted();
    const tool = await findCurrentTool(options.manager, serverId, toolName, {
      cacheMode: "bypass",
      signal,
    });
    if (!tool || isWidgetToolBlocked(tool._meta, options.blockModelOnlyCalls)) {
      return unavailableWidgetTool();
    }

    const invocationId = crypto.randomUUID();
    if (
      options.requireToolApproval &&
      (!options.driver ||
        !(await options.driver.approve(
          toolName,
          serverId,
          invocationId,
          signal,
          input,
          { app: true, isCurrentView, blockModelOnlyCalls: options.blockModelOnlyCalls },
        )))
    ) {
      if (options.driver?.deniedByPersona(invocationId)) return personaDeniedCallResult();
      signal?.throwIfAborted();
      if (isCurrentView && !isCurrentView()) return inactiveWidgetAction();
      options.onApprovalUnanswered?.({ serverId, toolName });
      return widgetToolApprovalDenied();
    }
    signal?.throwIfAborted();
    if (isCurrentView && !isCurrentView()) return inactiveWidgetAction();
    options.driver?.recordAppDispatch(invocationId, serverId, toolName, widgetId);
    const execute = () => dispatch(serverId, toolName, input);
    return options.driver
      ? options.driver.withInvocation(
          { serverId, toolName, id: invocationId },
          execute,
        )
      : execute();
  };
}

export function widgetToolApprovalDenied() {
  return refusedCallResult();
}

function unavailableWidgetTool() {
  return {
    isError: true,
    content: [{ type: "text", text: "Couldn't run this App action because its tool isn't available on the selected servers." }],
  };
}

function inactiveWidgetAction() {
  return {
    isError: true,
    content: [{ type: "text", text: "Couldn't run this App action because its view is no longer active. Select the App again and retry." }],
  };
}

export function createPersonaClientDriver(options: {
  choose: (
    request: PersonaClientRequest,
    signal: AbortSignal,
  ) => Promise<string>;
  turnSignal: () => AbortSignal | undefined;
  preferenceBinding?: PreferenceBinding;
  present?: (action: ScriptedClientAction, signal: AbortSignal) => Promise<void>;
}) {
  let order = 0;
  const seenApprovals = new Set<string>();
  const personaDenials = new Set<string>();
  const preferences = options.preferenceBinding && options.present
    ? new SwarmPreferences(options.preferenceBinding) : undefined;
  const reused = new Set<string>();
  let appsOmitted = 0;
  const appReuses: Array<{ invocationId: string; serverId: string; toolName: string; widgetId?: string }> = [];
  const receipts: ClientActionReceipt[] = [];
  const invocationContext = new AsyncLocalStorage<Invocation>();
  const active = new Set<Invocation>();

  async function withInvocation<T>(invocation: Invocation, execute: () => T | Promise<T>): Promise<T> {
    active.add(invocation);
    try {
      return await invocationContext.run(invocation, execute);
    } finally {
      active.delete(invocation);
    }
  }

  function invocationFor(serverId?: string, toolName?: string): Invocation | undefined {
    const current = invocationContext.getStore();
    if (current?.serverId === serverId && current && active.has(current)) {
      return !toolName || current.toolName === toolName ? current : undefined;
    }
    // Legacy transports can dispatch a question outside the call's async chain.
    const matches = [...active].filter((call) => call.serverId === serverId);
    const only = matches.length === 1 ? matches[0] : undefined;
    return only && (!toolName || only.toolName === toolName) ? only : undefined;
  }

  async function decide<T>(args: {
    timing?: ApprovalTiming;
    request: PersonaClientRequest;
    serverId?: string;
    toolName?: string;
    invocationId?: string;
    signal?: AbortSignal;
    supported?: boolean;
    fallback: T;
    toControl?: (value: T, requestId: string) => ScriptedClientAction;
    parse: (
      value: unknown,
    ) => { value: T; outcome: ClientActionReceipt["outcome"] } | undefined;
  }): Promise<T> {
    const turnSignal = options.turnSignal();
    if (!turnSignal) {
      args.timing?.("no_turn");
      return args.fallback;
    }
    const receipt: ClientActionReceipt = {
      id: crypto.randomUUID(),
      order: order++,
      actor: "persona",
      surface: "client",
      kind: args.request.kind,
      startedAt: Date.now(),
      elapsedMs: 0,
      outcome: "unavailable",
      ...(args.serverId && args.serverId.length <= 256
        ? { serverId: args.serverId }
        : {}),
      ...(args.toolName && args.toolName.length <= 256
        ? { toolName: args.toolName }
        : {}),
      ...(args.invocationId && args.invocationId.length <= 256
        ? { invocationId: args.invocationId }
        : {}),
    };
    const started = performance.now();
    try {
      if (args.supported === false) {
        args.timing?.("unsupported");
        receipt.outcome = "unsupported";
        return args.fallback;
      }
      const timeout = AbortSignal.timeout(replyTimeoutMs);
      const signal = AbortSignal.any([
        turnSignal,
        timeout,
        ...(args.signal ? [args.signal] : []),
      ]);
      let onAbort: (() => void) | undefined;
      try {
        signal.throwIfAborted();
        const cancelled = new Promise<never>((_, reject) => {
          onAbort = () => reject(signal.reason);
          signal.addEventListener("abort", onAbort, { once: true });
        });
        args.timing?.("persona_requested");
        const choice = options.choose(args.request, signal);
        const timing = args.timing;
        if (timing) {
          void choice.then(
            () => timing(signal.aborted ? "late_response" : "response"),
            () => undefined,
          );
        }
        const response = await Promise.race([choice, cancelled]);
        signal.throwIfAborted();
        receipt.outcome = "invalid";
        const parsed =
          response.length <= 5000
            ? args.parse(JSON.parse(unwrapPersonaJson(response)))
            : undefined;
        if (!parsed) {
          args.timing?.("invalid");
          return args.fallback;
        }
        if (options.present && args.toControl) {
          args.timing?.("presenting");
          receipt.outcome = "unavailable";
          await Promise.race([
            options.present(args.toControl(parsed.value, receipt.id), signal),
            cancelled,
          ]);
          signal.throwIfAborted();
        }
        receipt.outcome = parsed.outcome;
        return parsed.value;
      } catch {
        if (signal.aborted) receipt.outcome = "expired";
        args.timing?.(signal.aborted
          ? timeout.aborted && signal.reason === timeout.reason ? "timeout" : "cancelled"
          : receipt.outcome === "invalid" ? "invalid" : "unavailable");
        return args.fallback;
      } finally {
        if (onAbort) signal.removeEventListener("abort", onAbort);
      }
    } finally {
      receipt.elapsedMs = Math.max(0, Math.round(performance.now() - started));
      receipts.push(receipt);
    }
  }

  function answer(
    question: Question,
    signal?: AbortSignal,
  ): Promise<InputReply> {
    const { message, schema, serverId, toolName, mode } = question;
    const invocation = invocationFor(serverId, toolName);
    return decide<InputReply>({
      request: { kind: "question", message, schema },
      serverId,
      toolName: toolName ?? invocation?.toolName,
      invocationId: invocation?.id,
      signal,
      supported:
        mode !== "url" &&
        message.length <= 2000 &&
        JSON.stringify(schema ?? null).length <= 5600,
      fallback: { action: "decline" },
      toControl: (expected, requestId) => ({
        control: {
          kind: "question",
          request: {
            kind: "request",
            rendezvousId: requestId,
            serverId: serverId ?? "",
            message,
            requestedSchema: schema,
            mode: "form",
            expiresAt: Date.now() + replyTimeoutMs,
          },
        },
        expected,
      }),
      parse(value) {
        const reply = inputAnswerSchema.safeParse(value);
        if (!reply.success) return;
        const { action, content } = inputAnswerResult(reply.data);
        if (
          action === "accept" &&
          !validateContent(schema, content ?? {}).valid
        )
          return;
        return {
          value: { action, ...(content && { content }) },
          outcome: replyOutcome[action],
        };
      },
    });
  }

  function fromParams(
    params: Record<string, unknown>,
    serverId: string,
    toolName?: string,
  ): Question {
    return {
      serverId,
      toolName,
      message: typeof params.message === "string" ? params.message : "",
      schema: params.requestedSchema,
      mode: params.mode === "url" ? "url" : "form",
    };
  }

  const elicitationCallback: ElicitationCallback = (request) => answer(request);
  const taskHandlers: TaskInputHandlers = {
    elicitation: (params, ctx) => answer(fromParams(params, ctx.serverId)),
  };

  return {
    withInvocation,
    answer,
    elicitationCallback,
    taskHandlers,
    collectorFor(serverId: string): MrtrInputCollector {
      return async ({ state, inputRequests, signal }) => {
        const toolName =
          typeof state.originalParams.name === "string"
            ? state.originalParams.name
            : undefined;
        const responses: Record<string, InputReply> = Object.create(null);
        for (const [key, request] of Object.entries(inputRequests)) {
          const params = (request.params ?? {}) as Record<string, unknown>;
          responses[key] = await answer(
            fromParams(params, serverId, toolName),
            signal,
          );
        }
        return responses;
      };
    },
    approve(
      toolName: string,
      serverId: string,
      invocationId: string | undefined,
      signal?: AbortSignal,
      input: unknown = {},
      route?: ApprovalRoute,
      timing?: ApprovalTiming,
    ): Promise<boolean> {
      timing?.("driver");
      if (!invocationId || seenApprovals.has(invocationId)) {
        timing?.("duplicate_or_missing_id");
        return Promise.resolve(false);
      }
      seenApprovals.add(invocationId);
      const serialized = JSON.stringify(input);
      const inspectable = input !== null && typeof input === "object" && !Array.isArray(input) &&
        serialized !== undefined &&
        serialized.length <= 5000 &&
        serialized === JSON.stringify(redactSensitiveValue(input));
      const ask = () => decide<boolean>({
        timing,
        request: { kind: "approval", tool: toolName, arguments: inspectable ? input : null },
        supported: inspectable,
        serverId,
        toolName,
        invocationId,
        signal,
        fallback: false,
        toControl: (expected, requestId) => ({
          control: {
            kind: "approval",
            requestId,
            toolName,
            // Only inspectable approvals reach the parser.
            input: z.record(z.string(), z.unknown()).parse(input),
          },
          expected,
        }),
        parse(value) {
          const decision = approvalSchema.safeParse(value);
          if (!decision.success) return;
          const approved = decision.data.action === "approve";
          timing?.(approved ? "persona_approved" : "persona_denied");
          if (!approved) personaDenials.add(invocationId);
          return { value: approved, outcome: approved ? "approved" : "denied" };
        },
      });
      if (!preferences || !inspectable) return ask();
      const turn = options.turnSignal();
      if (!turn) {
        timing?.("no_turn");
        return Promise.resolve(false);
      }
      return preferences.decide({
        ...route, serverId, toolName, input,
        signal: AbortSignal.any([turn, ...(signal ? [signal] : [])]),
      }, ask, () => {
        timing?.("reused");
        reused.add(invocationId);
      });
    },
    recordAppDispatch(invocationId: string, serverId: string, toolName: string, widgetId?: string) {
      if (!reused.delete(invocationId)) return;
      if (appsOmitted || appReuses.length >= 64 || serverId.length > 256 || toolName.length > 256) {
        appsOmitted++;
        return;
      }
      appReuses.push({ invocationId, serverId, toolName, ...(widgetId && widgetId.length <= 256 && { widgetId }) });
    },
    resetPreferenceEvidence() {
      reused.clear();
      appReuses.length = 0;
      appsOmitted = 0;
    },
    get preferenceEvidence() {
      return { calls: reused, apps: appReuses, appsOmitted };
    },
    /** The persona was asked and said no, rather than never answering. */
    deniedByPersona(invocationId: string | undefined): boolean {
      return invocationId !== undefined && personaDenials.has(invocationId);
    },
    takeReceipts() {
      return receipts.splice(0).sort((left, right) => left.order - right.order);
    },
  };
}
