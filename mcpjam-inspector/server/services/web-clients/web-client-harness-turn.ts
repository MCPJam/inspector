import { inspectorDiscoveryRunMetadata } from "../../utils/discovery-run-metadata";
/**
 * A web client turn in the shape every harness turn returns, so the
 * Playground, evals, swarms and compare run it through the lifecycle they
 * already have: `runHarnessTurn` hands a web runtime's turn here first.
 *
 * Success adds the vendor's reply and the wire's tool calls to the
 * transcript and persists a turn trace with the forwarded route's receipt. A
 * page that could not be driven throws `WebClientRunError`, which every
 * caller already treats as a failed turn: the run failed, and nothing was
 * learned about the server. It still carries the calls that reached the
 * server first. A setting the vendor's app can't honor throws
 * `WebClientTurnRefusedError` before anything runs.
 */
import { randomUUID } from "node:crypto";
import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  type ModelMessage,
  type UIMessageChunk,
} from "ai";
import { CLAUDE_WEB_DEFAULT_MODEL_ID, claudeWebModelIdNamed } from "@/shared/claude-web-models";
import { HARNESS_DESCRIPTORS } from "@/shared/harness-descriptors";
import { approvalAnswerOf } from "@/shared/tool-approval";
import {
  WEB_CLIENT_DISPLAY_NAMES,
  webClientNeedsSignInLead,
  webClientVendorForRuntime,
  type WebClientRuntimeId,
} from "@/shared/web-clients";
import type { PersistedTurnTrace } from "../../utils/chat-ingestion.js";
import type { InfraFailureEvidence } from "../../utils/infra-failure-evidence.js";
import { writeTraceEvent } from "../../utils/live-chat-trace-stream.js";
import { buildHarnessMcpAtTurn } from "../../utils/harness/harness-mcp-receipt.js";
import { resolveHarnessMcpPlan } from "../../utils/harness/harness-mcp-plan.js";
import {
  harnessSystemPromptRefusalReason,
  turnReasoningEffortOf,
  type HarnessUnavailableKind,
} from "../../utils/harness/harness-availability.js";
import type { HarnessPolicyBlockRecord } from "../../utils/harness/harness-proxy-policy-enforcement.js";
import { harnessToolApprovalRefusalReason } from "../../utils/harness/harness-tool-approval.js";
import { getHarnessAdapter } from "../../utils/harness/registry.js";
import { CHATGPT_HOSTED_REFUSAL } from "../../utils/harness/real-ui/chatgpt-web.js";
import type { RealUiFailure } from "../../utils/harness/real-ui/page-module.js";
import {
  createUiChunkProvenanceSigner,
  historyProvenanceContextFor,
} from "../../utils/history-provenance.js";
import type {
  ChatEngineLoopResult,
  MCPJamHandlerOptions,
} from "../../utils/mcpjam-stream-handler.js";
import { logger } from "../../utils/logger.js";
import type { ScreenRecordingResult } from "../../utils/harness/real-ui/screen-recording.js";
import type { ChunkWriter } from "../../utils/stream-turn-driver.js";
import { calledAppTool } from "./evidence/app-tools.js";
import { webClientScope } from "./forwarding-recorder.js";
import { runWebClientTurn, type HeldWebTurn, type WebTurnReply } from "./run-web-client-turn.js";
import { watchTurnCalls } from "./turn-calls.js";
import { createWebTurnStream } from "./web-client-turn-stream.js";
import { webClientEnvironmentFor, webClientTurnsRunHosted } from "./web-client-environment.js";
import type { WebChatStart } from "./web-chat-threads.js";
import { WebAccountUnavailableError, rotateRunAccounts } from "./web-client-run.js";
import { webTurnMessages, webTurnSpans, withTurnCalls } from "./web-client-trace.js";
import {
  ambiguousExecutionMessage,
  runRecoverableWebTurn,
  webRecovery,
  type RecoverableWebTurnResult,
  type WebRunStop,
  type WebTurnPauseListener,
} from "./recovery/turn-recovery.js";

/** A run that stopped on the vendor's page. Never a server failure. */
export class WebClientRunError extends Error {
  readonly infrastructure = true;
  constructor(
    readonly failure: RealUiFailure,
    message: string,
    /** Set when recovery paused the run for a person, or found a call that may have run. */
    readonly stop?: WebRunStop,
    /** The calls that reached the server before the page stopped, on an errored step. */
    readonly turnTrace?: PersistedTurnTrace,
  ) {
    super(message);
    this.name = "WebClientRunError";
  }
}

/** The stop as structured evidence, for the eval infra classifier. */
export function webClientFailureEvidenceOf(
  error: unknown,
): InfraFailureEvidence | undefined {
  if (!(error instanceof WebClientRunError)) return undefined;
  return { source: "web_client", code: error.failure.kind };
}

/** What a person reads when the run stopped, and what fixes it. */
export function webClientFailureMessage(name: string, failure: RealUiFailure): string {
  switch (failure.kind) {
    case "needs_sign_in":
      return `${webClientNeedsSignInLead(name)} ${failure.message} Sign in again, then send again.`;
    case "plan_limit":
      return `${failure.message} The server was not graded.`;
    case "send_ambiguous":
      return `${failure.message} Open the chat in ${name} to see whether it ran.`;
    case "turn_running":
      return `${failure.message} Wait for it to finish, then send again.`;
    // The message already says what to do and when to send again.
    case "browser_not_installed":
    case "grant_refused":
      return failure.message;
    default:
      return `${name} stopped before the reply finished. ${failure.message} The server was not graded; retry the run.`;
  }
}

const lastUserMessage = (messages: readonly ModelMessage[]) =>
  [...messages].reverse().find((message) => message.role === "user");

function lastUserText(messages: readonly ModelMessage[]): string {
  const last = lastUserMessage(messages);
  if (!last) return "";
  if (typeof last.content === "string") return last.content;
  return last.content
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("\n")
    .trim();
}

/**
 * A turn refused before its page is driven, for a setting the vendor's app
 * can't honor or a browser it can't run in. `kind` is the one the preflight
 * refuses the same setting with.
 */
export class WebClientTurnRefusedError extends Error {
  constructor(
    readonly kind: Extract<HarnessUnavailableKind, "tool-approval" | "setting-unsupported" | "surface-unsupported">,
    message: string,
  ) {
    super(message);
    this.name = "WebClientTurnRefusedError";
  }
}

/**
 * The app runs its own tools where nothing can pause them, so a turn that
 * asks for approval is refused whole by the gate every runtime passes, never
 * denied call by call. It has no place for a host's system prompt either:
 * typed into the user's message it would change the chat being measured.
 * Only the message's text is typed, so a file or image would be dropped.
 */
function refuseUnsupportedSettings(runtimeId: WebClientRuntimeId, options: MCPJamHandlerOptions): void {
  const adapter = getHarnessAdapter(runtimeId);
  const approvalRefusal = harnessToolApprovalRefusalReason({
    adapter,
    mcpClient: "harness",
    requireToolApproval: options.requireToolApproval === true,
    hasSelectedMcpServers: (options.selectedServers?.length ?? 0) > 0,
  });
  if (approvalRefusal) throw new WebClientTurnRefusedError("tool-approval", approvalRefusal);
  const promptRefusal = harnessSystemPromptRefusalReason({
    adapter,
    systemPrompt: options.systemPrompt,
  });
  if (promptRefusal)
    throw new WebClientTurnRefusedError("setting-unsupported", promptRefusal);
  const latest = lastUserMessage(options.messages);
  if (latest && typeof latest.content !== "string" && latest.content.some((part) => part.type !== "text")) {
    throw new WebClientTurnRefusedError(
      "setting-unsupported",
      `${adapter.displayName} can only send text to ${HARNESS_DESCRIPTORS[runtimeId].runtimeName}, so it can't take attachments. Remove the attachment or choose another client.`,
    );
  }
}

/**
 * ChatGPT's prompt goes in after its plugin's mention, which the hosted
 * browser can't type. The page refuses that too, but only once a browser is
 * open, and there recovery reads it as a lost browser and opens another to
 * retry; refused here, no browser opens at all.
 */
function refuseHostedChatGpt(runtimeId: WebClientRuntimeId): void {
  if (runtimeId === "chatgpt-web" && webClientTurnsRunHosted()) {
    throw new WebClientTurnRefusedError("surface-unsupported", CHATGPT_HOSTED_REFUSAL);
  }
}

export async function runWebClientHarnessTurn(
  options: MCPJamHandlerOptions,
  streamSink: "ui" | "none",
): Promise<ChatEngineLoopResult> {
  const runtimeId = options.harness;
  const vendor = webClientVendorForRuntime(runtimeId);
  if (!runtimeId || !vendor || (runtimeId !== "claude-web" && runtimeId !== "chatgpt-web")) {
    throw new Error("This turn is not a web client turn.");
  }
  refuseUnsupportedSettings(runtimeId, options);
  refuseHostedChatGpt(runtimeId);
  const name = WEB_CLIENT_DISPLAY_NAMES[vendor];
  if (!options.projectId) {
    throw new Error(`${name} runs on a project's web account. Open a project, then send again.`);
  }
  const runId = options.evalIterationId ?? options.chatSessionId ?? options.journeyRunId ?? "playground";
  // The record the turn's tool calls are kept and deleted with, by its Convex
  // id: the eval iteration, else the swarm's journey run. A chat session's id
  // here is the client's, not its document's, so it names none.
  const ownerId = options.evalIterationId ?? options.journeyRunId;
  const runContext = options.webClientRun;
  const environment = await webClientEnvironmentFor({
    runtimeId,
    projectId: options.projectId,
    runId,
    ...(options.evalIterationId ? { iterationId: options.evalIterationId } : {}),
    ...(options.chatSessionId ? { chatSessionId: options.chatSessionId } : {}),
    ...(options.authHeader ? { bearer: options.authHeader } : {}),
    mcpClientManager: options.mcpClientManager,
    ...(runContext?.actor ? { actor: runContext.actor } : {}),
    ...(runContext?.webAccountIds
      ? {
          runWebAccountIds: rotateRunAccounts({
            runId: runContext.runId,
            ...(options.evalIterationId ? { iterationId: options.evalIterationId } : {}),
            webAccountIds: runContext.webAccountIds,
          }),
        }
      : {}),
  });
  if (!environment) {
    throw new Error(`${name} isn't set up on this server. Ask an admin to turn on web clients, then send again.`);
  }
  const messages = options.messages;
  const promptIndex = Math.max(0, messages.filter((m) => m.role === "user").length - 1);
  // Minted here, not by the turn, so this turn's calls can be watched from
  // before its first window opens (`turn-calls.ts`). A retry keeps it.
  const turnId = randomUUID();
  const serverIds = options.selectedServers ?? [];
  const threadId = options.evalIterationId
    ? `iteration:${options.evalIterationId}`
    : options.chatSessionId
      ? `chat:${options.chatSessionId}`
      : undefined;
  // The turn's effort, else its saved selection's; the adapter's table has
  // already refused one the site can't be set to.
  const reasoningEffort = turnReasoningEffortOf(options);
  const run = async (
    onPaused?: WebTurnPauseListener,
    writer?: ChunkWriter,
  ): Promise<ChatEngineLoopResult> => {
    const stream = createWebTurnStream({
      ...(writer ? { writer } : {}),
      turnId,
      promptIndex,
      modelId: options.modelId,
      harness: runtimeId,
      startedAt: Date.now(),
      ...(options.onToolCall ? { onToolCall: options.onToolCall } : {}),
      ...(options.onToolResult ? { onToolResult: options.onToolResult } : {}),
    });
    // The turn's own calls, raw, as the endpoint forwards them.
    const watch = watchTurnCalls({ turnId, serverIds, onUpdate: (call) => stream.call(call) });
    stream.start();
    // Logs: the endpoint files this turn's frames under the turn's scope.
    options.onHarnessMcpReady?.(Object.fromEntries(serverIds.map((id) => [id, webClientScope(id, turnId)])));
    const turn = {
      runtimeId,
      projectId: options.projectId!,
      serverIds,
      prompt: lastUserText(messages),
      modelId: options.modelId,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      runId,
      ...(ownerId ? { ownerId } : {}),
      turnId,
      ...(options.evalIterationId ? { iterationId: options.evalIterationId } : {}),
      approval: {
        requireToolApproval: options.requireToolApproval === true,
        answer: approvalAnswerOf(options.approvalMode),
      },
      // Accounted where the other runtimes' blocks are (`onHarnessPolicyBlocks`).
      ...(options.harnessToolPolicy
        ? {
            toolPolicy: {
              snapshots: options.harnessToolPolicy,
              onBlock: (block: HarnessPolicyBlockRecord) => options.onHarnessPolicyBlocks?.([block]),
            },
          }
        : {}),
      environment,
      ...(options.abortSignal ? { signal: options.abortSignal } : {}),
      ...(options.remainingTurnMs ? { remainingTurnMs: options.remainingTurnMs } : {}),
      // Only an eval asks for pictures of the vendor's page; the Playground never pays for them.
      evidence: Boolean(options.evalIterationId && options.onWebTurnEvidence),
      // claude.ai can show the reply before the App's frame: a tool that declares an App means one is coming.
      expectsApp: () => calledAppTool(watch.calls(), options.mcpClientManager, serverIds),
      // Only an eval with steps on the vendor's App keeps the window open after the reply.
      holdForSteps: Boolean(options.evalIterationId && options.onWebTurnHeld),
      // Only an eval records the vendor's window, from the send until it closes.
      video: Boolean(options.evalIterationId && options.onWebTurnVideo),
      onVideo: (video: ScreenRecordingResult) => options.onWebTurnVideo?.({ ...video, turnId, promptIndex }),
      // A Playground chat, or an eval iteration's turns, go on in one vendor chat.
      ...(threadId ? { thread: { key: `${runtimeId}:${options.projectId}:${threadId}`, promptIndex } } : {}),
      onChatStart: (start: WebChatStart) => {
        if (start !== "reopen_failed" && start !== "not_continued") return;
        logger.info("[web-clients] the turn started a new chat in place of the conversation's own", { runtimeId, start, promptIndex });
        stream.chatReset(start === "reopen_failed" ? "web-chat-gone" : "web-chat-not-continued");
      },
      onReply: (reply: WebTurnReply) => {
        stream.calls(withTurnCalls(reply.toolCalls, watch.calls()));
        stream.reply(reply.replyText);
      },
    };
    const recovery = webRecovery();
    let result: RecoverableWebTurnResult;
    try {
      result = recovery
        ? await runRecoverableWebTurn(turn, recovery, onPaused)
        : await runWebClientTurn(turn);
    } catch (error) {
      await watch.close();
      // Cards already streamed are closed and kept in the snapshot.
      if (!options.abortSignal?.aborted)
        stream.finish({ messages, spans: [], calls: withTurnCalls([], watch.calls()), failed: true });
      // The run's account is gone, so the run's pool stops handing it out.
      if (error instanceof WebAccountUnavailableError) runContext?.onAccountLost?.(error.message);
      // A Stop while the turn still waited its turn, before any page was
      // driven, ends it as the person's too, like a Stop on the page below.
      if (options.abortSignal?.aborted)
        return { messageHistory: messages, aborted: true };
      throw error;
    }
    // Another replica's late frames are drained before the turn is told.
    await watch.close();
    const calls = withTurnCalls(result.toolCalls, watch.calls());
    const modelId = traceModelId(options.modelId, result.ok ? result.page : undefined);
    const traceOf = (failed: boolean): PersistedTurnTrace => ({
      ...inspectorDiscoveryRunMetadata(undefined, true),
      turnId: result.turnId,
      promptIndex,
      startedAt: result.startedAt,
      endedAt: result.endedAt,
      spans: webTurnSpans({
        calls,
        turnId: result.turnId,
        startedAt: result.startedAt,
        endedAt: result.endedAt,
        promptIndex,
        modelId,
        failed,
        unread: result.ok && result.ledgerUnread === true,
      }),
      finishReason: failed ? "error" : "stop",
      modelId,
    });
    // A Stop ends the turn as the person's, whatever the page was doing.
    if (!result.ok && options.abortSignal?.aborted) return { messageHistory: messages, aborted: true };
    if (!result.ok) {
      const message =
        result.stop?.kind === "ambiguous_execution"
          ? ambiguousExecutionMessage(name, result.stop)
          : webClientFailureMessage(name, result.failure);
      // A signed-out account can't serve the run's later sessions either.
      if (result.failure.kind === "needs_sign_in") runContext?.onAccountLost?.(message);
      // What reached the server stays on the record; the run still failed.
      const failedTrace = traceOf(true);
      stream.calls(calls);
      stream.finish({ messages, spans: failedTrace.spans, calls, failed: true });
      throw new WebClientRunError(result.failure, message, result.stop, failedTrace);
    }
    if (result.evidence) options.onWebTurnEvidence?.({ ...result.evidence, turnId: result.turnId, promptIndex });
    if (result.held) handOver(result.held, promptIndex, options.onWebTurnHeld);
    const adapter = getHarnessAdapter(runtimeId);
    const plan = resolveHarnessMcpPlan({
      dispatch: { mcpClient: "harness" },
      forwardingRuntime: undefined,
      forwardingOrganization: true,
      accountRouting: false,
      forwardingEnabled: true,
      plane: undefined,
      selectedServerCount: options.selectedServers?.length ?? 0,
      localExecution: false,
      webConnector: true,
      admit: () => ({ gaps: [] }),
    });
    const harnessMcpAtTurn = buildHarnessMcpAtTurn({
      plan,
      // The vendor's own client did the handshake, so no profile of MCPJam's
      // is digested; the page module's version is the adapter's.
      connection: {
        plane: "web-authorized",
        serverCount: options.selectedServers?.length ?? 0,
        profileDigest: () => "",
      },
      pinnedRuntimeVersion: adapter.pinnedRuntimeVersion,
      observedRuntimeVersion: undefined,
      adapterVersion: adapter.pinnedRuntimeVersion,
      requireNativeToolDiscovery: false,
    });
    const turnTrace: PersistedTurnTrace = {
      ...inspectorDiscoveryRunMetadata(undefined, true),
      ...traceOf(false),
      ...(harnessMcpAtTurn ? { harnessMcpAtTurn } : {}),
    };
    const messageHistory = [
      ...messages,
      ...webTurnMessages(result.page.conversation, calls, result.turnId, result.ledgerUnread),
    ];
    stream.calls(calls);
    stream.reply(result.page.conversation.replyText);
    stream.finish({ messages: messageHistory, spans: turnTrace.spans, calls, failed: false });
    await options.onConversationComplete?.(messageHistory, turnTrace);
    return { messageHistory, turnTrace, aborted: false };
  };

  if (streamSink === "none") return run();
  // The reply is signed as this server's own as it streams (MJ-009), as every
  // engine's is, so it stays in model context when the conversation goes on
  // with another client. A no-op where nothing can be signed.
  const provenance = historyProvenanceContextFor(
    options.projectId,
    options.chatSessionId,
  );
  const signChunk = provenance && createUiChunkProvenanceSigner(provenance);
  let settled: ChatEngineLoopResult = { messageHistory: messages, aborted: false };
  const stream = createUIMessageStream({
    execute: async ({ writer }) => {
      // The pause panel's data: who can finish signing in, and the request.
      settled = await run((paused, pausedTurnId) => {
        writer.write({ type: "data-web-run-paused", data: { ...paused, clientName: name } });
        const interval = options.heartbeatIntervalMs ?? 15_000;
        if (!Number.isFinite(interval) || interval < 1) return;
        const timer = setInterval(() => {
          writeTraceEvent(writer, { type: "heartbeat", turnId: pausedTurnId, promptIndex });
        }, interval);
        return () => clearInterval(timer);
      }, writer);
    },
    onError: (error) => (error instanceof Error ? error.message : String(error)),
  });
  return {
    get messageHistory() {
      return settled.messageHistory;
    },
    get turnTrace() {
      return settled.turnTrace;
    },
    aborted: false,
    response: createUIMessageStreamResponse({
      stream: signChunk
        ? stream.pipeThrough(
            new TransformStream<UIMessageChunk, UIMessageChunk>({
              transform(chunk, controller) {
                for (const out of signChunk(chunk)) controller.enqueue(out);
              },
            }),
          )
        : stream,
    }),
  };
}

/** Gives a held turn to its holder; with none, or one that fails, the turn closes. */
function handOver(held: HeldWebTurn, promptIndex: number, onHeld: MCPJamHandlerOptions["onWebTurnHeld"]): void {
  try {
    if (onHeld) {
      onHeld({ ...held, promptIndex });
      return;
    }
  } catch (error) {
    logger.warn("[web-clients] a held turn could not be handed over; closing it", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
  void held.release();
}

/**
 * The model a web turn's trace names: the run's own when the chat was set
 * to it, else the model the chat used. That one is named by its Claude web
 * id where it has one (`claude-web/default` runs on `claude-web/sonnet-5.5`),
 * and by the vendor's name otherwise (a model the turn couldn't set).
 */
export function traceModelId(
  runModelId: string,
  page: { model?: string; modelPinned?: true } | undefined,
): string {
  if (!page?.model) return runModelId;
  if (page.modelPinned && runModelId !== CLAUDE_WEB_DEFAULT_MODEL_ID) return runModelId;
  return claudeWebModelIdNamed(page.model) ?? page.model;
}
