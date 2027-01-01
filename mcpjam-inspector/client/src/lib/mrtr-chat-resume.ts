/**
 * Hosted-chat MRTR resume helpers (MCP 2026-07-28 §12.5, browser consumer leg).
 *
 * A hosted chat turn whose tool call returns `input_required` SUSPENDS: the
 * worker persists the operation to a durable continuation, emits a
 * `data-mrtr-input-required` part, and finishes the stream with the tool-call
 * left unresolved in the transcript. The browser answers by re-driving an
 * ordinary chat turn that carries an `mrtrResume` descriptor — the server then
 * drives the retry leg, splices the real tool result into that tool-call slot,
 * and resumes the agent loop.
 *
 * The descriptor names WHICH tool-call slot the driven result fills and which
 * account asked, both as the data part named them. The browser checks that the
 * call is still open in its own message history — which is exactly the history
 * it will resend — using the same "unresolved tool-call" rule the server
 * re-validates with (`hasUnresolvedToolCall`). A wrong id cannot escalate: the
 * continuation binding is enforced server-side, so it only mis-slots the
 * caller's own history, and the server rejects an id that is absent or already
 * answered.
 */

import type { UIMessage } from "@ai-sdk/react";
import type { HostedMrtrRound } from "@/stores/hosted-mrtr-store";
import type {
  MrtrContinuationOutcome,
  MrtrElicitationResponse,
} from "@/shared/mrtr-continuation";

/**
 * Tool part states that mean "this call has NOT been answered yet". The AI SDK
 * marks a resolved call `output-available` / `output-error`; anything earlier
 * is still open, which is precisely the slot a suspended MRTR operation left
 * behind.
 */
const UNRESOLVED_TOOL_STATES = new Set([
  "input-streaming",
  "input-available",
  "approval-requested",
  "approval-responded",
]);

interface ToolPartLike {
  type: string;
  toolCallId?: unknown;
  toolName?: unknown;
  input?: unknown;
  state?: unknown;
  errorText?: unknown;
  output?: unknown;
}

function isToolPart(part: unknown): part is ToolPartLike {
  if (typeof part !== "object" || part === null) return false;
  const type = (part as { type?: unknown }).type;
  return (
    typeof type === "string" &&
    (type.startsWith("tool-") || type === "dynamic-tool")
  );
}

/** The tool name a part refers to (`tool-<name>` parts encode it in the type). */
function toolNameOf(part: ToolPartLike): string | undefined {
  if (typeof part.toolName === "string") return part.toolName;
  return part.type.startsWith("tool-")
    ? part.type.slice("tool-".length)
    : undefined;
}

/**
 * Find the tool-call slot a suspended MRTR round belongs to: the call the
 * round names. A round from an older server names none, and gets the most
 * recent unresolved tool call in the transcript, preferring one whose tool
 * name matches the round's `operationLabel`.
 *
 * Returns `undefined` when nothing matches — the caller must then fail fast
 * (withdraw the continuation) rather than send a resume the server would
 * reject, or worse, splice a result into an unrelated call.
 */
export function findUnresolvedMrtrToolCallId(
  messages: readonly UIMessage[],
  operationLabel?: string,
  toolCallId?: string,
): string | undefined {
  let fallback: string | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!message || message.role !== "assistant") continue;
    const parts = Array.isArray(message.parts) ? message.parts : [];
    for (let j = parts.length - 1; j >= 0; j--) {
      const part = parts[j];
      if (!isToolPart(part)) continue;
      if (typeof part.toolCallId !== "string" || !part.toolCallId) continue;
      if (
        typeof part.state === "string" &&
        !UNRESOLVED_TOOL_STATES.has(part.state)
      ) {
        continue;
      }
      if (toolCallId) {
        if (part.toolCallId === toolCallId) return toolCallId;
        continue;
      }
      if (operationLabel && toolNameOf(part) === operationLabel) {
        return part.toolCallId;
      }
      // Keep the newest unresolved call as the fallback, but keep scanning for
      // a name match: a multi-call step can leave several open slots and only
      // the matching one belongs to this round.
      fallback ??= part.toolCallId;
    }
  }
  return fallback;
}

/**
 * Find the open `read_mcp_resource` call a suspended `resources/read` round
 * belongs to when the round, from an older server, does not name the call. The
 * round is labelled with the URI (a long one is cut and ends in `…`), never a
 * tool name, and every read shares one tool name, so match each call's input:
 * by URI and server, else by URI alone. The newest wins a tie.
 */
export function findSuspendedReadToolCallId(
  messages: readonly UIMessage[],
  round: Pick<HostedMrtrRound, "method" | "operationLabel" | "serverId" | "serverName" | "toolCallId">,
): string | undefined {
  const { method, operationLabel: label, serverId, serverName } = round;
  if (round.toolCallId || method !== "resources/read" || !label) return undefined;
  const isRoundUri = (uri: unknown) =>
    uri === label || (label.endsWith("…") && String(uri).startsWith(label.slice(0, -1)));
  // The names `resolveMcpResourceServers` can give this server.
  const servers: unknown[] = [serverName, serverId, `${serverName} (${serverId})`];
  const reads = messages
    .flatMap((message): unknown[] => (message.role === "assistant" ? message.parts : []))
    .filter(isToolPart)
    .filter((part) => toolNameOf(part) === "read_mcp_resource")
    .filter((part) => UNRESOLVED_TOOL_STATES.has(String(part.state)))
    .map((part) => ({
      ...(part.input as { server?: unknown; uri?: unknown } | undefined),
      toolCallId: String(part.toolCallId),
    }))
    .filter((read) => isRoundUri(read.uri))
    .reverse();
  return (reads.find((read) => servers.includes(read.server)) ?? reads[0])?.toolCallId;
}

/** The `mrtrResume` descriptor a resuming chat request carries. */
export interface MrtrChatResumeBody {
  toolCallId: string;
  serverId: string;
  connectionId?: string;
  continuationId: string;
  round: number;
  responses: Record<string, MrtrElicitationResponse>;
}

export function buildMrtrChatResumeBody(args: {
  toolCallId: string;
  serverId: string;
  connectionId?: string;
  continuationId: string;
  round: number;
  responses: Record<string, MrtrElicitationResponse>;
}): { mrtrResume: MrtrChatResumeBody } {
  return {
    mrtrResume: {
      toolCallId: args.toolCallId,
      serverId: args.serverId,
      ...(args.connectionId ? { connectionId: args.connectionId } : {}),
      continuationId: args.continuationId,
      round: args.round,
      responses: args.responses,
    },
  };
}

/** Owned rounds carry the exact original engine id, never a name/order guess. */
export function buildOwnedMrtrChatResumeBody(args: {
  operation: import("@/shared/mrtr-continuation").MrtrOwnedModelOperation;
  serverId: string;
  continuationId: string;
  round: number;
  responsesBlobId: string;
}) {
  return {
    mrtrResume: {
      toolCallId: args.operation.toolCallId,
      serverId: args.serverId,
      continuationId: args.continuationId,
      round: args.round,
      pluginModelOperation: args.operation,
      responsesBlobId: args.responsesBlobId,
    },
  };
}

/** A coded error whose code the feature-health catalog can keep. */
function codedError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

/** An MCP error result (`isError: true`) can still reach `output-available`. */
function toolResultError(output: unknown): unknown {
  const result = output as
    | { isError?: unknown; content?: { text?: unknown }[] }
    | null
    | undefined;
  if (typeof result !== "object" || result?.isError !== true) return undefined;
  const text = Array.isArray(result.content) ? result.content[0]?.text : "";
  return streamError(new Error(typeof text === "string" ? text : ""));
}

/** A failed turn or tool call streams its error code as the error's text. */
function streamError(error: unknown): unknown {
  return error instanceof Error && /^[A-Z][A-Z0-9_]+$/.test(error.message)
    ? codedError(error.message)
    : error;
}

/**
 * When an owned resume's answer is applied. `submitMrtrResume` sends the
 * resume turn without waiting for it, so the answer's outcome waits here:
 * applied once the turn resolves the tool call or asks for its next round,
 * failed with the turn's stream error, and withdrawn (AbortError, never
 * recorded) only when the turn was aborted. A turn that finishes normally
 * with neither is `refused`: the server ends a resume it skips (a stale or
 * already-resolved tool call) that way, so the answer was never applied.
 * `track` settles with nothing when applied, else with that error; it never
 * rejects, so an answer nobody observes leaves no unhandled rejection.
 */
export function createMrtrResumeOutcomes() {
  const pending = new Map<string, (error?: unknown) => void>();
  /**
   * How each tracked turn ended, oldest first. `useChat` reports `onError` and
   * `onFinish` before that turn's send resolves, so they belong to the oldest.
   */
  const running: { error?: unknown; aborted: boolean }[] = [];
  /** The tool call resolved (`resolved`), or asked for its next round. */
  const settle = (
    toolCallId: string,
    resolved?: { outcome: MrtrContinuationOutcome; toolError?: true },
  ) =>
    pending.get(toolCallId)?.(
      !resolved
        ? undefined
        : resolved.outcome !== "completed"
          ? codedError(`CONTINUATION_${resolved.outcome.toUpperCase()}`)
          : resolved.toolError
            ? new Error("The resumed tool call returned an error result")
            : undefined,
    );
  return {
    settle,
    /** The running turn's stream error, from `useChat`'s `onError`. */
    fail(error: unknown) {
      if (running[0]) running[0].error = error;
    },
    /** The running turn ended, from `useChat`'s `onFinish`. */
    finish(isAbort: boolean) {
      if (running[0]) running[0].aborted = isAbort;
    },
    track(toolCallId: string, send: () => Promise<unknown>): Promise<unknown> {
      const ended: { error?: unknown; aborted: boolean } = { aborted: false };
      running.push(ended);
      let resolveApplied!: (error?: unknown) => void;
      const applied = new Promise<unknown>((resolve) => {
        resolveApplied = resolve;
      });
      // A later round reuses the tool call id, so settle and remove only
      // this registration.
      const resolveOwn = (error?: unknown) => {
        if (pending.get(toolCallId) === resolveOwn) pending.delete(toolCallId);
        resolveApplied(error);
      };
      pending.set(toolCallId, resolveOwn);
      const failed = (error: unknown) => resolveOwn(streamError(error));
      void send()
        .finally(() => running.splice(running.indexOf(ended), 1))
        .then(
          () =>
            failed(
              ended.error ??
                (ended.aborted
                  ? new DOMException(
                      "Chat resume stopped. Send your message again to continue.",
                      "AbortError",
                    )
                  : codedError("refused")),
            ),
          failed,
        );
      return applied;
    },
  };
}

/**
 * When a chat's inline form answer is applied. An inline form (a Codex turn)
 * keeps its tool call open while the answer goes through the form's
 * rendezvous row, and the server then retries the call with it. The answer is
 * applied once that call has an output, and failed when the call errors or
 * the turn fails. A turn that ends with the call still open refused it, unless
 * it was stopped (AbortError, never recorded). Outcomes never reject.
 */
export function createInlineFormOutcomes() {
  const pending = new Map<string, ((error?: unknown) => void)[]>();
  const settle = (toolCallId: string, error?: unknown) => {
    const answers = pending.get(toolCallId) ?? [];
    pending.delete(toolCallId);
    for (const resolve of answers) resolve(error);
  };
  const toolCalls = (messages: readonly UIMessage[]) =>
    messages.flatMap((message) =>
      (Array.isArray(message?.parts) ? (message.parts as unknown[]) : []).filter(
        isToolPart,
      ),
    );
  const observe = (messages: readonly UIMessage[]) => {
    if (!pending.size) return;
    for (const part of toolCalls(messages)) {
      if (typeof part.toolCallId !== "string") continue;
      if (part.state === "output-available")
        settle(part.toolCallId, toolResultError(part.output));
      else if (part.state === "output-error")
        settle(part.toolCallId, streamError(new Error(String(part.errorText))));
    }
  };
  return {
    /** Waits for the open tool call `toolCallId`; undefined when it isn't open. */
    track(toolCallId: string, messages: readonly UIMessage[]) {
      const open = toolCalls(messages).some(
        (part) =>
          part.toolCallId === toolCallId &&
          typeof part.state === "string" &&
          UNRESOLVED_TOOL_STATES.has(part.state),
      );
      if (!open) return undefined;
      return new Promise<unknown>((resolve) =>
        pending.set(toolCallId, [...(pending.get(toolCallId) ?? []), resolve]),
      );
    },
    observe,
    /** The running turn's stream error, from `useChat`'s `onError`. */
    fail(error: unknown) {
      for (const toolCallId of [...pending.keys()])
        settle(toolCallId, streamError(error));
    },
    /** The running turn ended, from `useChat`'s `onFinish`. */
    finish(isAbort: boolean, message: UIMessage) {
      observe([message]);
      for (const toolCallId of [...pending.keys()])
        settle(
          toolCallId,
          isAbort
            ? new DOMException(undefined, "AbortError")
            : codedError("refused"),
        );
    },
  };
}

export interface PendingMrtrResume {
  continuationId: string;
  round: number;
}

/**
 * Consume a one-shot `mrtrResume` descriptor at the transport send boundary.
 *
 * AI SDK's `sendAutomaticallyWhen` reuses the initial send's `options.body` on
 * automatic client-tool continuations. Allowing `mrtrResume` only while it
 * matches the armed resume keeps the initial resume intact, omits it from any
 * automatic continuation, and lets a later independent resume arm its own.
 */
export function consumeOneShotMrtrResume<T extends { body?: unknown }>(
  options: T,
  pending: PendingMrtrResume | null,
): { options: T; consumed: boolean } {
  const body = options.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { options, consumed: false };
  }
  if (!("mrtrResume" in body) || body.mrtrResume === undefined) {
    return { options, consumed: false };
  }
  const descriptor = body.mrtrResume as {
    continuationId?: unknown;
    round?: unknown;
  } | null;
  if (
    pending &&
    descriptor &&
    typeof descriptor === "object" &&
    descriptor.continuationId === pending.continuationId &&
    descriptor.round === pending.round
  ) {
    return { options, consumed: true };
  }
  const restBody = { ...(body as Record<string, unknown>) };
  delete restBody.mrtrResume;
  return {
    options: {
      ...options,
      body: Object.keys(restBody).length > 0 ? restBody : undefined,
    },
    consumed: false,
  };
}
