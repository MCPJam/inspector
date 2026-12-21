/**
 * One turn of Claude web or ChatGPT web.
 *
 * Resolve the project's web account and a connector per server, open a turn
 * window on each connector whose `approve` hook is this turn's approval
 * policy (E3: MCPJam's gate decides every call the vendor's client sends),
 * drive the vendor's page, and close every window in a finally. The reply
 * comes from the vendor's saved conversation and the tool calls from the
 * forwarding endpoint's ledger (`webClientToolCallLedger.forTurn`).
 *
 * A page that cannot be driven is a failure of the RUN, typed by the page
 * module, and never a verdict on the project's server, which was not
 * measured. A turn opens a new chat unless it names its conversation's
 * `thread` and an earlier turn of it here sent to a chat the site still has:
 * then it goes on there (`web-chat-threads.ts`). A new Playground chat or
 * eval iteration is a new thread, so it never inherits another's chat.
 */
import {
  grantError,
  keptTurnLease,
  turnLeaseDeadline,
  type GrantFailure,
  type KeptLease,
  type ReleaseOutcome,
  type TurnLease,
} from "./turn-lease.js";
import type { LeaseRequest } from "./front-desk.js";
import { webTurnApprover } from "./turn-approval.js";
export { webTurnApprover } from "./turn-approval.js";
import type { ModelReasoningEffort } from "@mcpjam/sdk/host-config/internal";
import { createHash, randomUUID } from "node:crypto";
import {
  type ToolPolicySnapshot,
} from "@mcpjam/sdk/contract";
import {
  type TurnApprovalPolicy,
} from "@/shared/tool-approval";
import {
  WEB_CLIENT_SITES,
  webClientVendorForRuntime,
  webConnectorPath,
  type WebClientRuntimeId,
  type WebConnectorAuth,
} from "@/shared/web-clients";
import {
  type HarnessPolicyBlockRecord,
} from "../../utils/harness/harness-proxy-policy-enforcement.js";
import { chatgptWebPageModule } from "../../utils/harness/real-ui/chatgpt-web.js";
import { claudeWebPageModule } from "../../utils/harness/real-ui/claude-web.js";
import { MCPJAM_CONNECTOR_PREFIX } from "../../utils/harness/real-ui/mcpjam-connector.js";
import {
  driveRealUiTurn,
  type RealUiTurnResult,
} from "../../utils/harness/real-ui/drive-turn.js";
import {
  RealUiError,
  needsSignIn,
  SENT_STEPS,
  type PendingStep,
  type RealUiFailure,
  type RealUiConnector,
  type RealUiPageModule,
} from "../../utils/harness/real-ui/page-module.js";
import type { PageDriver } from "../../utils/harness/real-ui/page-driver.js";
import { logger } from "../../utils/logger.js";
import {
  webClientToolCallLedger,
  type ToolCallLedger,
} from "./tool-call-ledger.js";
import {
  TurnWindowConflictError,
  webClientTurnWindows,
  type TurnWindowStore,
} from "./turn-windows.js";
import type { WebClientEnvironment, WebTurnOutcome } from "./web-client-environment.js";
import { matchWebToolCalls, type WebToolCall } from "./web-client-trace.js";
import { captureReplyEvidence, type WebTurnEvidence } from "./evidence/capture.js";
import { appsShown, waitForNewestApp } from "./vendor-app-wait.js";
import {
  webChatThreads,
  type WebChatStart,
  type WebChatThread,
  type WebChatThreads,
} from "./web-chat-threads.js";
import { watchTurnCalls, type TurnCall, type TurnReceiptReader } from "./turn-calls.js";
import { leaseReceipts, ledgerReceipts, NO_RECEIPTS } from "./turn-receipts.js";
import type { ScreenRecording, ScreenRecordingResult } from "../../utils/harness/real-ui/screen-recording.js";

/** The approval this turn applies, from the turn's policy (`turnApprovalPolicy`). */
export type WebTurnApproval = {
  /** The host's switch as the turn's origin applies it (`appliedToolApproval`). */
  requireToolApproval: boolean;
  answer: TurnApprovalPolicy["answer"];
};

/** The run's sealed tool policy by server id (`harnessToolPolicy`), and where its refusals go. */
export type WebTurnToolPolicy = {
  snapshots: Readonly<Record<string, ToolPolicySnapshot>>;
  onBlock?: (block: HarnessPolicyBlockRecord) => void;
};

export type WebClientTurnInput = {
  runtimeId: WebClientRuntimeId;
  projectId: string;
  serverIds: readonly string[];
  prompt: string;
  /** The run's model, by MCPJam's id; the chat is set to it where the vendor's page allows. */
  modelId?: string;
  /** The run's effort; the chat is set to it where the vendor's page allows. */
  reasoningEffort?: ModelReasoningEffort;
  runId: string;
  /**
   * The Convex id of the eval iteration or journey run the turn's tool calls
   * are kept and deleted with. A Playground turn has none.
   */
  ownerId?: string;
  /** The eval iteration the turn belongs to, so a sign-in request names it. */
  iterationId?: string;
  turnId?: string;
  approval: WebTurnApproval;
  toolPolicy?: WebTurnToolPolicy;
  environment: WebClientEnvironment;
  connectorAuth?: WebConnectorAuth;
  signal?: AbortSignal;
  /**
   * The turn's lease across its tries, from recovery: the try goes on under
   * it and leaves its release to recovery, after the last try.
   */
  keptLease?: KeptLease;
  /** Process defaults unless a test or a durable store supplies its own. */
  turnWindows?: TurnWindowStore;
  ledger?: ToolCallLedger;
  /** Where the turn's receipts are read; by default its lease's, or this process's ledger. */
  receipts?: TurnReceiptReader;
  pageModule?: RealUiPageModule;
  stepTimeoutMs?: number;
  replyTimeoutMs?: number;
  /**
   * How long the turn waits, in all, for a connector and then a local
   * browser profile another turn is using.
   */
  connectorWaitMs?: number;
  connectorPollMs?: number;
  remainingTurnMs?: () => number;
  /**
   * The reply and its calls, as soon as the conversation is read and before
   * the turn lets go of its browser, so nothing after it delays the reply.
   */
  onReply?: (reply: WebTurnReply) => void;
  /** Capture the vendor's page after the reply, for an eval's judge. Off by default. */
  evidence?: boolean;
  /** With `evidence`: whether the turn called a tool that declares an MCP App, so the capture waits for it to appear. */
  expectsApp?: () => boolean;
  /**
   * Keep the turn's browser and windows open after a reply, for an eval's
   * steps on the vendor's App: the result's `held` closes them. Off by default.
   */
  holdForSteps?: boolean;
  /**
   * Record the turn's window from the send until it closes, held or not, and
   * hand the video, or why there is none, to `onVideo`. Off by default.
   */
  video?: boolean;
  onVideo?: (result: ScreenRecordingResult) => void;
  /** The conversation this turn belongs to, to go on in its vendor chat. */
  thread?: WebChatThread;
  /** The process's threads unless a test supplies its own. */
  threads?: WebChatThreads;
  /** How the turn's vendor chat began, once its reply is read. */
  onChatStart?: (start: WebChatStart) => void;
};

/** A finished turn whose browser and windows stay open for an eval's steps. */
export type HeldWebTurn = {
  turnId: string;
  driver: PageDriver;
  module: RealUiPageModule;
  /** In a continued chat, the Apps earlier turns drew: the steps act only on later ones. */
  appsBefore?: number;
  /** Calls MCPJam forwarded for the turn since it was held. */
  calls(): TurnCall[];
  /** Closes the turn's browser and windows. Never throws; later calls do nothing. */
  release(): Promise<void>;
};

export type WebTurnReply = { replyText: string; toolCalls: WebToolCall[] };

/**
 * One turn at a time per connector: the endpoint attributes each call to the
 * connector's open turn. Runs that share an account and a server (compared
 * runs, Playground panes) take turns rather than failing the later one.
 */
const CONNECTOR_WAIT_MS = 10 * 60_000;
const CONNECTOR_POLL_MS = 2_000;

/** Another turn holds the connector, here or on another replica. */
function connectorBusy(error: unknown): boolean {
  return (
    error instanceof TurnWindowConflictError ||
    (error instanceof RealUiError && error.failure.kind === "turn_running")
  );
}

/**
 * Waits `ms`, or less once `signal` stops the run. It never rejects, so the
 * caller checks the signal after.
 */
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

type TurnRelease = {
  releasePending?: Exclude<ReleaseOutcome, "released">;
  grantFailure?: GrantFailure;
};

export type WebClientTurnResult = TurnRelease & (
  | {
      ok: true;
      turnId: string;
      startedAt: number;
      endedAt: number;
      page: RealUiTurnResult;
      /** The turn's ledger couldn't be read: its calls are unknown, not none. */
      ledgerUnread?: boolean;
      toolCalls: WebToolCall[];
      /** Present when the turn asked for evidence. */
      evidence?: WebTurnEvidence;
      /** Present when the turn was held for steps; the caller must release it. */
      held?: HeldWebTurn;
    }
  | {
      ok: false;
      turnId: string;
      startedAt: number;
      endedAt: number;
      /** Always the run's: the server was not measured. */
      infrastructure: true;
      failure: RealUiFailure;
      pendingStep?: PendingStep;
      /** What reached the server before the run stopped. */
      toolCalls: WebToolCall[];
    });

const PAGE_MODULES: Record<WebClientRuntimeId, RealUiPageModule> = {
  "claude-web": claudeWebPageModule,
  "chatgpt-web": chatgptWebPageModule,
};

/**
 * MCPJam's own name for the connector it adds, so it never touches another.
 * The vendors find a connector by name, so a short hash keeps two servers
 * whose names start alike apart, and the name stays within 31 characters.
 */
export function webConnectorName(serverId: string): string {
  const hash = createHash("sha256").update(serverId).digest("hex").slice(0, 8);
  return [MCPJAM_CONNECTOR_PREFIX, serverId.slice(0, 15).trim(), hash].filter(Boolean).join(" ");
}

/**
 * Takes the turn's connector URLs and ids out of a failure. A capability
 * connector's id is its credential, and a browser error quotes the value it
 * was typing. In place, so a caller that branches on the error's type still
 * can, and in the stack too, which loggers print.
 */
function redactConnectors(error: unknown, connectorIds: Iterable<string>, publicBaseUrl: string): void {
  if (!(error instanceof Error)) return;
  const marks: Array<[secret: string, mark: string]> = [];
  for (const id of connectorIds) {
    const path = webConnectorPath(id);
    if (URL.canParse(path, publicBaseUrl)) marks.push([new URL(path, publicBaseUrl).href, "[connector URL]"]);
    marks.push([encodeURIComponent(id), "[connector id]"], [id, "[connector id]"]);
  }
  const redact = (text: string) =>
    marks.reduce((out, [secret, mark]) => (secret ? out.split(secret).join(mark) : out), text);
  error.message = redact(error.message);
  if (typeof error.stack === "string") error.stack = redact(error.stack);
  if (error instanceof RealUiError) error.failure.message = redact(error.failure.message);
}

export async function runWebClientTurn(
  input: WebClientTurnInput,
): Promise<WebClientTurnResult> {
  const vendor = webClientVendorForRuntime(input.runtimeId);
  if (!vendor) throw new Error(`Not a web client runtime: ${input.runtimeId}`);
  const windows = input.turnWindows ?? webClientTurnWindows;
  const ledger = input.ledger ?? webClientToolCallLedger;
  const env = input.environment;
  const module = input.pageModule ?? env.pageModule ?? PAGE_MODULES[input.runtimeId];
  const threads = input.threads ?? webChatThreads;
  // Only a site whose chats can be reopened goes on in one; elsewhere every
  // turn opens a new chat, as it always has, and says nothing about it.
  const thread = module.openConversation ? input.thread : undefined;
  // From when the page turn returns, its prompt is in the vendor's chat.
  let sentToChat = false;
  const turnId = input.turnId ?? randomUUID();
  const startedAt = Date.now();
  const serverOfConnector = new Map<string, string>();
  const opened: string[] = [];
  const desk = env.turnGate?.frontDesk;
  // A try under recovery goes on under the turn's one lease, which recovery
  // releases after the last try; a turn run on its own keeps its own.
  const leases = input.keptLease ?? (desk && keptTurnLease(desk, turnLeaseDeadline(startedAt)));
  const ownLeases = input.keptLease ? undefined : leases;
  let lease: TurnLease | undefined;
  let released = false;
  const release: TurnRelease = {};
  let browser: Awaited<ReturnType<WebClientEnvironment["openBrowser"]>> | undefined;
  let held: HeldWebTurn | undefined;
  let recording: ScreenRecording | undefined;
  let webAccountId: string | undefined;
  const blocked: HarnessPolicyBlockRecord[] = [];
  let unread = false;
  // One receipt path, whichever ledger keeps the turn's calls.
  const receipts = () =>
    input.receipts ?? (lease ? leaseReceipts(lease) : leases ? NO_RECEIPTS : ledgerReceipts(ledger));
  const wireCalls = async (conversation: Parameters<typeof matchWebToolCalls>[0]["conversation"]) => {
    const wire = await receipts().forTurn(turnId);
    unread = wire === null;
    // A policy denial is also the run's policy block, as the local gate reports one.
    for (const receipt of wire ?? []) {
      if (receipt.state !== "refused" || !receipt.denial) continue;
      const toolCallId = receipt.toolUseId ?? receipt.id;
      if (blocked.some((item) => item.toolCallId === toolCallId)) continue;
      const block = { ...receipt.denial, toolName: receipt.toolName, toolCallId,
        at: Date.parse(receipt.forwardedAt), serverId: serverOfConnector.get(receipt.connectorId) };
      blocked.push(block);
      input.toolPolicy?.onBlock?.(block);
    }
    return matchWebToolCalls({
      wire: wire ?? [],
      conversation,
      serverOfConnector: (connectorId) => serverOfConnector.get(connectorId),
      blocked,
    });
  };
  try {
    const account = await env.resolveAccount({ projectId: input.projectId, vendor });
    webAccountId = account.webAccountId;
    const recalled = thread && threads.recall(thread, account.webAccountId);
    const continueUrl = recalled && "conversationUrl" in recalled ? recalled.conversationUrl : undefined;
    const connectors: RealUiConnector[] = [];
    const forwardingOrigin = new URL(env.publicBaseUrl).origin;
    for (const serverId of input.serverIds) {
      const { connectorId, auth } = await env.ensureConnector({
        projectId: input.projectId,
        webAccountId: account.webAccountId,
        serverId,
        auth: input.connectorAuth ?? "oauth",
      });
      serverOfConnector.set(connectorId, serverId);
      connectors.push({
        name: webConnectorName(serverId),
        url: new URL(webConnectorPath(connectorId), env.publicBaseUrl).href,
        forwardingOrigin,
        ...(auth ? { auth } : {}),
      });
    }
    // One deadline for both waits, so a busy local profile never adds its own
    // wait to a busy connector's.
    const waitUntil = Date.now() + (input.connectorWaitMs ?? CONNECTOR_WAIT_MS);
    if (leases) {
      input.signal?.throwIfAborted();
      // The wait bounds only the retries below; the lease itself must last
      // the whole turn, and an eval's steps on its held page after it.
      const request: LeaseRequest = {
        ...leases.desk.identity, version: 1, target: input.runtimeId,
        projectId: input.projectId, webAccountId: account.webAccountId,
        turnId, runId: input.runId, deadlineAt: leases.deadlineAt,
        ...(input.ownerId ? { ownerId: input.ownerId } : {}),
        accountAffinity: "required", isolation: "fresh_chat",
        servers: [...serverOfConnector.values()].map((serverId) => {
          const policy = input.toolPolicy && Object.hasOwn(input.toolPolicy.snapshots, serverId)
            ? input.toolPolicy.snapshots[serverId] : undefined;
          return { serverId, approval: { ...input.approval, ...(policy ? { policy } : {}) } };
        }),
      };
      let answer = await leases.desk.request(request);
      while (
        answer.outcome === "wait" && answer.holding?.status !== "held" &&
        (answer.reason === "connector_busy" || answer.reason === "account_busy" || answer.reason === "runner_busy")
      ) {
        const remaining = waitUntil - Date.now();
        if (remaining <= 0) break;
        const delay = Math.min(remaining, input.connectorPollMs ?? CONNECTOR_POLL_MS);
        if (input.remainingTurnMs && delay >= input.remainingTurnMs()) break;
        await pause(delay, input.signal);
        input.signal?.throwIfAborted();
        if (Date.now() >= waitUntil) break;
        answer = await leases.desk.request(request);
      }
      if (answer.outcome !== "granted") {
        release.grantFailure = answer;
        // Placeholder copy, as for the grant's other refusals (`turn-lease.ts`).
        if (answer.outcome === "wait" && answer.reason === "account_not_signed_in")
          throw needsSignIn("signed_out", "sign_in_check", "Sign in to the account to resume the run.");
        throw grantError(answer);
      }
      lease = leases.take(request, answer, serverOfConnector);
      input.signal?.throwIfAborted();
    } else {
      await openWindows(
        webTurnApprover(
          input.approval,
          input.toolPolicy && {
            ...input.toolPolicy,
            serverOf: (id) => serverOfConnector.get(id),
            onBlock: (block) => {
              blocked.push(block);
              input.toolPolicy?.onBlock?.(block);
            },
          },
        ),
        waitUntil,
      );
    }
    const signal = lease ? AbortSignal.any([lease.signal, ...(input.signal ? [input.signal] : [])]) : input.signal;
    browser = await env.openBrowser({
      webAccountId: account.webAccountId,
      sites: module.sites.length ? module.sites : WEB_CLIENT_SITES[vendor],
      ...(signal ? { signal } : {}),
      waitUntil,
    });
    const turnDriver = browser.driver;
    // A continued chat already shows earlier turns' Apps; the waits below
    // are for this turn's.
    let appsBefore: number | undefined;
    const countApps = Boolean(continueUrl && (input.evidence || input.holdForSteps || input.expectsApp));
    const page = await driveRealUiTurn({
      module,
      driver: browser.driver,
      connectors,
      prompt: input.prompt,
      ...(input.modelId ? { modelId: input.modelId } : {}),
      ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
      journal: lease?.journal ?? env.journal,
      turnKey: turnId,
      ...(account.accountEmail ? { expectedEmail: account.accountEmail } : {}),
      ...(input.stepTimeoutMs ? { stepTimeoutMs: input.stepTimeoutMs } : {}),
      ...(input.replyTimeoutMs ? { replyTimeoutMs: input.replyTimeoutMs } : {}),
      ...(signal ? { signal } : {}),
      ...(continueUrl ? { continueConversationUrl: continueUrl } : {}),
      ...(lease || input.video || countApps
        ? {
            beforeSend: async () => {
              lease?.assertActive();
              if (input.video) startVideo(turnDriver);
              if (countApps) appsBefore = await appsShown(turnDriver, module);
            },
          }
        : {}),
    });
    sentToChat = true;
    if (thread) {
      threads.remember(thread, { webAccountId: account.webAccountId, conversationUrl: page.conversation.url });
      // A resumed turn reports how its earlier attempt's chat began.
      const start: WebChatStart =
        page.chatStart && page.chatStart !== "new"
          ? page.chatStart
          : recalled && "start" in recalled
            ? recalled.start
            : continueUrl
              ? "continued"
              : "new";
      try {
        input.onChatStart?.(start);
      } catch (error) {
        logger.warn("[web-clients] how the turn's chat began could not be reported", {
          runtimeId: input.runtimeId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    try {
      input.onReply?.({ replyText: page.conversation.replyText, toolCalls: await wireCalls(page.conversation.toolCalls) });
    } catch (error) {
      // The reply is still the turn's result, read again by the caller.
      logger.warn("[web-clients] the reply could not be streamed as it was read", {
        runtimeId: input.runtimeId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
    // After the reply is out and before the window closes. Never throws, so
    // a capture can't resend the prompt or start recovery.
    const evidence = input.evidence
      ? await captureReplyEvidence({
          driver: browser.driver,
          module,
          ...(signal ? { signal } : {}),
          ...(input.expectsApp ? { expectApp: input.expectsApp } : {}),
          ...(appsBefore !== undefined ? { appsBefore } : {}),
        })
      : undefined;
    // Without a capture, still wait for the vendor's App: claude.ai loads it
    // after the reply, and its first calls (a checkpoint to restore) reach
    // the server only while this turn's windows are open.
    if (!input.evidence && input.expectsApp?.()) {
      try {
        await waitForNewestApp(browser.driver, module, {
          ...(signal ? { signal } : {}),
          ...(appsBefore !== undefined ? { appsBefore } : {}),
        });
      } catch (error) {
        // The reply and its calls are already out, so like the capture above
        // a Stop or a page that can't be read here keeps the turn's result.
        logger.warn("[web-clients] the vendor's App couldn't be waited for after the reply", {
          runtimeId: input.runtimeId,
          stopped: input.signal?.aborted === true,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const toolCalls = await wireCalls(page.conversation.toolCalls);
    // An App's calls during the steps still reach this turn while its windows stay open.
    if (input.holdForSteps) held = holdTurn(browser.driver, appsBefore);
    else await closeAll();
    await report({ ok: true, webAccountId: account.webAccountId, account: page.account });
    return {
      ok: true,
      ...release,
      turnId,
      startedAt,
      endedAt: Date.now(),
      page,
      toolCalls,
      ...(unread ? { ledgerUnread: true } : {}),
      ...(evidence ? { evidence } : {}),
      ...(held ? { held } : {}),
    };
  } catch (error) {
    // Once the prompt may be in a chat, however the turn then failed, that
    // chat is ahead of the conversation, so its next turn starts a new one.
    if (thread && (sentToChat || (error instanceof RealUiError && SENT_STEPS.has(error.failure.step)))) {
      threads.forget(thread);
    }
    // A Stop goes up as the run's own cancellation: no page failed, and an
    // abort's message is read-only, so redacting it would throw instead.
    if (input.signal?.aborted && error === input.signal.reason) throw error;
    redactConnectors(error, serverOfConnector.keys(), env.publicBaseUrl);
    if (!(error instanceof RealUiError)) throw error;
    // The reason goes in the message too: the dev logger prints no fields.
    logger.warn(`[web-clients] turn stopped: ${error.failure.kind} at ${error.failure.step}`, {
      runtimeId: input.runtimeId,
      kind: error.failure.kind,
      step: error.failure.step,
    });
    try {
      await closeAll();
    } finally {
      // A durable close that fails is retried below; the account still
      // hears how the turn ended.
      if (webAccountId) {
        await report({
          ok: false,
          webAccountId,
          failure: error.failure,
          ...(error.pendingStep ? { pendingStep: error.pendingStep } : {}),
        });
      }
    }
    return {
      ok: false,
      ...release,
      turnId,
      startedAt,
      endedAt: Date.now(),
      infrastructure: true,
      failure: error.failure,
      ...(error.pendingStep ? { pendingStep: error.pendingStep } : {}),
      toolCalls: await wireCalls([]),
    };
  } finally {
    // A held turn is closed by whoever holds it.
    if (!held) await closeAll();
  }

  function holdTurn(driver: PageDriver, appsBefore: number | undefined): HeldWebTurn {
    const watch = watchTurnCalls({ turnId, serverIds: input.serverIds });
    let released: Promise<void> | undefined;
    return {
      turnId,
      driver,
      module,
      ...(appsBefore !== undefined ? { appsBefore } : {}),
      calls: () => watch.calls(),
      release: () =>
        (released ??= (async () => {
          try {
            await watch.close();
          } finally {
            await closeAll();
          }
        })()),
    };
  }

  /**
   * Opens the turn's window on every connector, or none: while another turn
   * holds one, this turn lets go of all it took, waits, and tries again.
   * Taking them in one order, and never holding one while waiting, means two
   * turns can't each wait on the other.
   */
  async function openWindows(
    approve: ReturnType<typeof webTurnApprover>,
    deadline: number,
  ) {
    const connectorIds = [...serverOfConnector.keys()].sort();
    for (;;) {
      // A stopped run takes no connector, so it opens no browser either.
      input.signal?.throwIfAborted();
      try {
        for (const connectorId of connectorIds) {
          windows.open({ connectorId, runId: input.runId, turnId, approve });
          opened.push(connectorId);
          await env.turnGate?.open({ connectorId, runId: input.runId, turnId });
        }
        return;
      } catch (error) {
        if (!connectorBusy(error)) throw error;
        await closeWindows();
        if (Date.now() >= deadline) {
          throw new RealUiError({
            kind: "turn_running",
            step: "connector",
            message: "Another run is still using this connector.",
          });
        }
        await pause(input.connectorPollMs ?? CONNECTOR_POLL_MS, input.signal);
      }
    }
  }

  /**
   * A durable close that fails stays pending, so the next call retries it.
   * It never throws: the turn's own result or error stands.
   */
  async function closeWindows() {
    if (ownLeases && !released) {
      released = true;
      const outcome = await ownLeases.release();
      if (outcome !== "released") release.releasePending = outcome;
    }
    for (const connectorId of opened) {
      if (windows.active(connectorId)?.turnId === turnId) windows.close(turnId);
    }
    try {
      if (opened.length > 0) await env.turnGate?.close(turnId);
      opened.length = 0;
    } catch (error) {
      // Failing a turn that already ran would lose its evidence and make a
      // caller send the prompt again, and a window nobody closes lapses on
      // the backend.
      logger.warn("[web-clients] the turn's durable window did not close", {
        runtimeId: input.runtimeId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * From the send, keeping only frames the module lets be captured: drawn on
   * the chat page, not the new chat that greets the account by name, and
   * after the account's chrome was hidden, which the first check does.
   */
  function startVideo(driver: PageDriver) {
    if (!driver.recordScreen) {
      input.onVideo?.({ ok: false, reason: "This browser can't record the vendor's page." });
      return;
    }
    recording = driver.recordScreen({ keepFrame: (takenAt) => module.captureSafe(driver, { takenAt }) });
  }

  /** Encodes the video and hands it over. Never throws. */
  async function handOverVideo(video: ScreenRecording | undefined) {
    if (!video) return;
    const result = await video.stop();
    try {
      input.onVideo?.(result);
    } catch (error) {
      logger.warn("[web-clients] the turn's video could not be handed over", {
        runtimeId: input.runtimeId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Closes this turn's windows and browser, whichever way it ended; the
   * browser closes either way. The video's capture ends first, while the page
   * is open, and its encode runs after, so it holds neither the connector nor
   * the browser.
   */
  async function closeAll() {
    const video = recording;
    recording = undefined;
    await video?.end();
    const open = browser;
    browser = undefined;
    try {
      await closeWindows();
    } finally {
      await closeBrowser(open);
      await handOverVideo(video);
    }
  }

  /**
   * Records how the turn ended on the account. The turn's result is the
   * evidence, so a report that fails is logged and never replaces it.
   */
  async function report(outcome: WebTurnOutcome) {
    try {
      await env.onOutcome?.(outcome);
    } catch (error) {
      logger.warn("[web-clients] the turn's outcome could not be recorded on the account", {
        runtimeId: input.runtimeId,
        ok: outcome.ok,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * The turn's result is the evidence, so a browser that won't close is
   * logged and never thrown in its place.
   */
  async function closeBrowser(open: typeof browser) {
    try {
      await open?.close();
    } catch (error) {
      redactConnectors(error, serverOfConnector.keys(), env.publicBaseUrl);
      logger.warn("[web-clients] the turn's browser did not close", {
        runtimeId: input.runtimeId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
