import type {
  HarnessV1,
  HarnessV1ContinueTurnOptions,
  HarnessV1PromptControl,
  HarnessV1PromptTurnOptions,
} from "@ai-sdk/harness";
import {
  caseApprovalBlockedResult,
  type ClientDenial,
  RECORDED_APPROVAL_DENIAL,
  PERSONA_APPROVAL_DENIAL,
  SYNTHETIC_SESSION_APPROVAL_DENIAL,
  personaDeniedCallResult,
  refusedCallResult,
} from "@/shared/tool-approval";
import { coerceToolInput } from "./tool-input.js";
import type { ToolExecutionOptions } from "ai";

/** The call a native request is about, as the runtime's `tool-call` named it. */
export interface NativeRequestCall {
  name: string;
  /** The runtime's own name for a built-in, when it differs (`Bash`). */
  nativeName?: string;
  input: unknown;
}

/** MCPJam's answer to a native request: run the call, refuse it with a
 *  reason the model reads, or leave it to the person in the conversation.
 *  `unanswered` marks a refusal made because no one could approve the call:
 *  its result is reported as MCPJam's refusal, never a person's. */
export type NativeRequestDecision =
  | { kind: "approve" }
  | { kind: "deny"; reason: string; unanswered?: true; authored?: true }
  | { kind: "ask" };

type Answer = Exclude<NativeRequestDecision, { kind: "ask" }>;
type ApprovalRequest = { approvalId: string; toolCallId: string };
export type OnClientDenial = (toolCallId: string, decision: ClientDenial, reason?: string) => void;

/** The runtime words a refused call's result as the user's rejection; the
 *  turn reports what happened instead. */
function reportNativeDenial<P extends { type: string }>(
  part: P,
  refusals: ReadonlyMap<string, Extract<Answer, { kind: "deny" }>>,
): P {
  if (part.type !== "tool-result") return part;
  const answer = refusals.get((part as { toolCallId?: string }).toolCallId ?? "");
  return answer === undefined
    ? part
    : answer.authored
      ? { ...part, result: caseApprovalBlockedResult("denied"), isError: false }
      : { ...part, result: refusedCallResult(answer.reason), isError: true };
}

/**
 * Answer a runtime's native requests in MCPJam. `decide` sees the call each
 * request is about, or nothing when the runtime named none. A request it
 * leaves to a person, and one a continuation already carries the person's
 * decision for, reaches the caller unchanged. Framework host-tool gates are
 * not native requests and stay intact.
 */
export function withNativeRequestDecisions<T extends HarnessV1>(
  harness: T,
  decide: (call: NativeRequestCall | undefined, request: ApprovalRequest) =>
    NativeRequestDecision | Promise<Answer>,
  settings: {
    pendingApprovalIds?: ReadonlySet<string>;
    onAnswer?: (approvalId: string, answer: Answer) => void;
    onClientDenial?: OnClientDenial;
  } = {},
): T {
  const pendingApprovalIds = settings.pendingApprovalIds ?? new Set<string>();
  return new Proxy(harness, {
    get(target, key) {
      if (key !== "doStart") {
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      }
      return async (startOptions: Parameters<T["doStart"]>[0]) => {
        const session = await target.doStart(startOptions);
        return new Proxy(session, {
          get(sessionTarget, method) {
            if (method !== "doPromptTurn" && method !== "doContinueTurn") {
              const value = Reflect.get(sessionTarget, method);
              return typeof value === "function"
                ? value.bind(sessionTarget)
                : value;
            }
            return async (
              options:
                HarnessV1PromptTurnOptions | HarnessV1ContinueTurnOptions,
            ) => {
              const seen = new Set<string>();
              const toolCalls = new Map<string, NativeRequestCall>();
              const refusals = new Map<string, Extract<Answer, { kind: "deny" }>>();
              const queued: Array<{ request: ApprovalRequest; answer: Answer | Promise<Answer> }> = [];
              let control: HarnessV1PromptControl | undefined;
              let pending = Promise.resolve();
              let fail!: (error: unknown) => void;
              const failure = new Promise<never>((_, reject) => {
                fail = reject;
              });
              // Startup may emit before the caller can attach to done.
              void failure.catch(() => {});
              const submit = (
                { approvalId, toolCallId }: ApprovalRequest,
                proposed: Answer | Promise<Answer>,
              ) => {
                pending = pending.then(async () => {
                  const answer = await proposed;
                  if (!control?.submitToolApproval)
                    throw new Error(
                      "Runtime cannot answer its native approval request",
                    );
                  if (answer.kind === "deny" && (answer.unanswered || answer.authored)) {
                    refusals.set(toolCallId, answer);
                    settings.onClientDenial?.(toolCallId, answer.authored ? "denied" : "refused", answer.reason);
                  }
                  await control.submitToolApproval({
                    approvalId,
                    approved: answer.kind === "approve",
                    ...(answer.kind === "deny"
                      ? { reason: answer.reason }
                      : {}),
                  });
                  settings.onAnswer?.(approvalId, answer);
                });
                void pending.catch(fail);
              };
              const emit: typeof options.emit = (part) => {
                if (part.type === "tool-call") {
                  if (toolCalls.size >= 1024) toolCalls.delete(toolCalls.keys().next().value!);
                  toolCalls.set(part.toolCallId, {
                    name: part.toolName,
                    ...(part.nativeName ? { nativeName: part.nativeName } : {}),
                    input: coerceToolInput(part.input),
                  });
                }
                if (part.type !== "tool-approval-request") {
                  options.emit(reportNativeDenial(part, refusals));
                  return;
                }
                if (seen.has(part.approvalId)) return;
                const decision = pendingApprovalIds.has(part.approvalId)
                  ? ({ kind: "ask" } as const)
                  : decide(toolCalls.get(part.toolCallId), part);
                if (!(decision instanceof Promise) && decision.kind === "ask") {
                  options.emit(part);
                  return;
                }
                seen.add(part.approvalId);
                if (decision instanceof Promise) void decision.catch(fail);
                if (control) submit(part, decision);
                else queued.push({ request: part, answer: decision });
              };
              control = await (method === "doPromptTurn"
                ? sessionTarget.doPromptTurn({
                    ...options,
                    emit,
                  } as HarnessV1PromptTurnOptions)
                : sessionTarget.doContinueTurn({ ...options, emit }));
              for (const { request, answer } of queued)
                submit(request, answer);
              return {
                ...control,
                submitToolResult: control.submitToolResult?.bind(control),
                submitToolApproval: control.submitToolApproval?.bind(control),
                submitUserMessage: control.submitUserMessage?.bind(control),
                done: Promise.race([
                  Promise.resolve(control.done).then(() => pending),
                  failure,
                ]),
              };
            };
          },
        });
      };
    },
  });
}

export const APPROVE_NATIVE_REQUEST: Answer = { kind: "approve" };

export const DENIED_BY_CASE: Answer = {
  kind: "deny",
  reason: RECORDED_APPROVAL_DENIAL,
  authored: true,
};

export function nativeCaseApprovalAnswer(answer: "approved" | "denied" | "refused"): Answer {
  return answer === "approved" ? APPROVE_NATIVE_REQUEST : answer === "denied" ? DENIED_BY_CASE : DENY_UNANSWERED;
}

/** MCPJam's answer when nobody can answer: the engine's own denial, so the
 *  model reads the same refusal whichever engine ran the turn. */
export const DENY_UNANSWERED: Answer = {
  kind: "deny",
  reason: SYNTHETIC_SESSION_APPROVAL_DENIAL,
  unanswered: true,
};

/** The simulated user was asked and said no: an answer, not a missing one. */
export const DENIED_BY_PERSONA: Answer = {
  kind: "deny",
  reason: PERSONA_APPROVAL_DENIAL,
};

/**
 * Answer native requests with one answer: approve (the person pre-approved,
 * or a later gate decides) or deny (nobody can answer). `covers` picks the
 * calls it answers; the rest reach the caller unchanged. Framework host-tool
 * gates are not native requests and remain intact.
 */
export function withAnsweredNativeRequests<T extends HarnessV1>(
  harness: T,
  answer: Answer,
  settings: {
    onAnswer?: (approvalId: string) => void;
    onClientDenial?: OnClientDenial;
    pendingApprovalIds?: ReadonlySet<string>;
    /** Sees the call's input too: some runtimes name the server only there. */
    covers?: (toolName: string | undefined, input: unknown) => boolean;
  } = {},
): T {
  const { covers } = settings;
  return withNativeRequestDecisions(
    harness,
    (call) =>
      !covers || covers(call?.name, call?.input) ? answer : { kind: "ask" },
    {
      pendingApprovalIds: settings.pendingApprovalIds,
      onAnswer: (approvalId) => settings.onAnswer?.(approvalId),
      onClientDenial: settings.onClientDenial,
    },
  );
}

/**
 * The host-tool half of a turn nobody can answer: each tool whose own
 * declaration asks is refused where it runs, with {@link DENY_UNANSWERED}'s
 * reason in place of its result, and asks nothing. A function-form
 * declaration counts as asking, as it does for `HarnessAgent`'s map.
 */
export function withDeniedGatedHostTools<T extends Record<string, unknown>>(
  tools: T,
  authorize?: (name: string, input: unknown, options: ToolExecutionOptions<unknown>) => Promise<boolean | "denied">,
  onClientDenial?: OnClientDenial,
): T {
  const out: Record<string, unknown> = { ...tools };
  for (const [name, tool] of Object.entries(tools)) {
    const declared = (tool as { needsApproval?: unknown } | undefined)
      ?.needsApproval;
    if (declared !== true && typeof declared !== "function") continue;
    const execute = (tool as { execute?: (input: unknown, options: ToolExecutionOptions<unknown>) => unknown }).execute;
    out[name] = {
      ...(tool as object),
      needsApproval: false,
      execute: async (input: unknown, options: ToolExecutionOptions<unknown>) => {
        const answer = declared === true && execute
          ? await authorize?.(name, input, options)
          : undefined;
        if (answer === true && execute) {
          options.abortSignal?.throwIfAborted();
          return execute(input, options);
        }
        if (answer === "denied") return personaDeniedCallResult();
        onClientDenial?.(options.toolCallId, "refused");
        return refusedCallResult();
      },
    };
  }
  return out as T;
}
