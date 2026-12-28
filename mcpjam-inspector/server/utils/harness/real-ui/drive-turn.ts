/**
 * One turn on a vendor's website, in the same order for every site: check the
 * account, make sure the connector is there, open a new chat (or reopen the
 * one the conversation's earlier turns went to), enable the connector, send the prompt exactly once, answer the app's own approval
 * prompts until the reply has finished, then read the saved conversation.
 *
 * EXACTLY ONCE. The journal records the send before the click, and only when
 * the turn has no record yet, so of two runs at once one sends and the other
 * stops as `send_ambiguous`. A run that restarts and finds that record looks
 * for a chat created since then that holds the prompt, records it as sent and
 * continues there; when no chat holds it, the send may still have happened,
 * so the turn stops as `send_ambiguous` rather than send again. A send that
 * fails after the record stops the same way.
 */
import type { ModelReasoningEffort } from "@mcpjam/sdk/host-config/internal";
import { PageDriverError, type PageDriver } from "./page-driver.js";
import {
  RealUiError,
  needsSignIn,
  pageChanged,
  type PendingStep,
  type RealUiConnector,
  type RealUiPageModule,
  type RealUiStep,
  type SavedConversation,
  type TurnModule,
  type TurnConversation,
  type WebAccountIdentity,
} from "./page-module.js";

/**
 * The chat as the turn set it up for the send: its model and effort, how it
 * began, and the replies it already showed. Kept with the send, so a resumed
 * turn, which reads none of them, reports what ran and waits for its own
 * reply rather than an earlier turn's.
 */
export type JournaledChat = {
  model?: string;
  modelPinned?: true;
  effort?: string;
  chatStart?: ChatStart;
  repliesBefore?: number;
};

/** How a turn's chat began: a new chat, the conversation's own continued, or a new one because that one was gone. */
type ChatStart = "new" | "continued" | "reopen_failed";

/** `at` is when the send began, just before the click, in both states. */
export type SendJournalEntry =
  | ({ state: "sending"; at: string } & JournaledChat)
  | ({ state: "sent"; at: string; conversationUrl?: string } & JournaledChat);

/** Where a turn records its send. Hosted runs need a durable one. */
export interface SendJournal {
  notSent?(turnKey: string): Promise<void>;
  read(turnKey: string): Promise<SendJournalEntry | undefined>;
  write(turnKey: string, entry: SendJournalEntry): Promise<void>;
  /**
   * Records `entry` only when `turnKey` has no entry, as one atomic step, and
   * resolves true when it did. Of two runs on one turn, only the one whose
   * claim succeeds may click send.
   */
  claim(
    turnKey: string,
    entry: Extract<SendJournalEntry, { state: "sending" }>,
  ): Promise<boolean>;
}

export function createMemorySendJournal(): SendJournal {
  const entries = new Map<string, SendJournalEntry>();
  return {
    async read(turnKey) {
      return entries.get(turnKey);
    },
    async write(turnKey, entry) {
      entries.set(turnKey, entry);
    },
    async claim(turnKey, entry) {
      // No await comes between the check and the set, so no other claim can
      // land between them.
      if (entries.has(turnKey)) return false;
      entries.set(turnKey, entry);
      return true;
    },
  };
}

export type RealUiTurnInput = {
  module: RealUiPageModule;
  driver: PageDriver;
  /** One per server the turn uses, each pointed at the forwarding endpoint. */
  connectors: ReadonlyArray<RealUiConnector>;
  prompt: string;
  journal: SendJournal;
  /** Stable for the turn across restarts: the journal's key. */
  turnKey: string;
  stepTimeoutMs?: number;
  replyTimeoutMs?: number;
  signal?: AbortSignal;
  /** The email the project saved for this web account, when it has one. */
  expectedEmail?: string;
  /** Called when the turn starts a step, for progress, traces and recovery. */
  onStep?: (step: RealUiStep, pending: PendingStep) => void;
  /** The run's model, by MCPJam's id; the chat is set to it where the module can. */
  modelId?: string;
  /**
   * The run's effort; the chat is set to it where the module can. The
   * harness's effort table refuses one earlier for a module that can't.
   */
  reasoningEffort?: ModelReasoningEffort;
  /**
   * A chat an earlier turn of this conversation sent to, to go on in rather
   * than open a new one. When the site no longer has it, the turn opens a
   * new chat and says so (`chatStart`).
   */
  continueConversationUrl?: string;
  /** Called, and awaited, the moment the prompt is about to be sent. */
  beforeSend?: () => void | Promise<void>;
};

export type RealUiTurnResult<Conversation extends TurnConversation = SavedConversation> = {
  account: WebAccountIdentity;
  conversation: Conversation;
  approvalsAnswered: number;
  finishedSignals: string[];
  /** The prompt was found already sent by an earlier attempt. */
  resumed: boolean;
  /** The model the chat used, as the site names it, where the module reads one. */
  model?: string;
  /** The chat was set to the run's model, rather than left as it opened. */
  modelPinned?: true;
  /** The effort the chat used, as the site names it, where the module reads one. */
  effort?: string;
  /**
   * How the turn's chat began: a new chat, the conversation's own continued,
   * or a new one because that one was gone. A resumed turn reports its
   * earlier attempt's.
   */
  chatStart?: ChatStart;
};

const STEP_TIMEOUT_MS = 60_000;
const REPLY_TIMEOUT_MS = 5 * 60_000;
const REPLY_POLL_MS = 500;

export async function driveRealUiTurn(
  input: RealUiTurnInput,
): Promise<RealUiTurnResult> {
  const page = input.module;
  return driveClientTurn({
    ...input,
    continueRef: input.continueConversationUrl,
    module: {
      ...page,
      resume: (driver, ref) => driver.navigate(ref),
      currentRef: (driver) => driver.url(),
      waitFor: (driver, condition, options) => driver.waitFor(condition, options),
      async send(driver, prompt, ctx) {
        const { conversationUrl, repliesBefore } = await page.send(driver, prompt, ctx);
        return { conversationRef: conversationUrl, repliesBefore };
      },
      async findSent(driver, prompt, ctx, since) {
        const found = await page.findSent(driver, prompt, ctx, since);
        return found && { conversationRef: found.conversationUrl };
      },
    },
  });
}

export type ClientTurnInput<Driver, Conversation extends TurnConversation> =
  Omit<RealUiTurnInput, "driver" | "module" | "continueConversationUrl"> & {
    driver: Driver;
    module: TurnModule<Driver, Conversation>;
    continueRef?: string;
    now?: () => Date;
  };

export async function driveClientTurn<Driver, Conversation extends TurnConversation>(
  input: ClientTurnInput<Driver, Conversation>,
): Promise<RealUiTurnResult<Conversation>> {
  const { module, driver, signal, now = () => new Date() } = input;
  const ctx = { signal, timeoutMs: input.stepTimeoutMs ?? STEP_TIMEOUT_MS };
  let step: RealUiStep = "sign_in_check";
  let pending: PendingStep | undefined;
  // From just before the click until the journal confirms the send, the
  // prompt may already be in a chat.
  let sendUnconfirmed = false;
  const enter = (next: RealUiStep) => {
    step = next;
    pending = { stepId: next, startedAt: now().toISOString(), turnId: input.turnKey };
    input.onStep?.(next, pending);
  };
  try {
    if (module.checkIdentity) {
      enter("identity");
      await module.checkIdentity(driver, ctx);
    }
    enter("sign_in_check");
    const account = await module.signedIn(driver, ctx);
    if (
      input.expectedEmail &&
      account.email?.toLowerCase() !== input.expectedEmail.toLowerCase()
    ) {
      throw needsSignIn(
        "wrong_account",
        "sign_in_check",
        "The browser is signed in to a different account than the one saved for this project.",
      );
    }
    enter("connector");
    const selected = input.connectors.map((connector) => connector.name);
    for (const connector of input.connectors) {
      await module.ensureConnector(driver, connector, ctx, selected);
    }

    let conversationRef: string | undefined;
    let resumed = false;
    let model: string | undefined;
    let modelPinned = false;
    let effort: string | undefined;
    let chatStart: RealUiTurnResult["chatStart"];
    // Replies the chat showed before the send, so an earlier turn's reply
    // never reads as this one's finishing.
    let repliesBefore: number | undefined;
    // When the send began, for a send journaled before its chat was known.
    let sentWithoutChatAt: string | undefined;
    const journaled = await input.journal.read(input.turnKey);
    if (journaled) {
      enter("send");
      // A sent entry names its own chat. Another turn may have sent the same
      // prompt since, so the newest chat holding it can be someone else's,
      // and one from before the send began always is.
      const found =
        journaled.state === "sent" && journaled.conversationUrl
          ? { conversationRef: journaled.conversationUrl }
          : await module.findSent(driver, input.prompt, ctx, journaled.at);
      if (!found) {
        throw new RealUiError({
          kind: "send_ambiguous",
          step: "send",
          message:
            "An earlier attempt may have sent this prompt, and no chat shows it. It was not sent again.",
        });
      }
      conversationRef = found.conversationRef;
      resumed = true;
      ({ model, effort, chatStart, repliesBefore } = journaled);
      modelPinned = journaled.modelPinned === true;
      // Recorded with its chat, so a later restart comes straight back here
      // rather than search again and take a newer chat with the same prompt.
      await input.journal.write(input.turnKey, {
        state: "sent",
        at: journaled.at,
        conversationUrl: conversationRef,
        ...journaledChat({ model, modelPinned, effort, chatStart, repliesBefore }),
      });
      await module.resume(driver, conversationRef);
    } else {
      enter("new_chat");
      chatStart = await openChat(module, driver, input.continueRef, ctx);
      ({ model, pinned: modelPinned } = await chatModel(module, driver, input.modelId, ctx));
      effort = await chatEffort(module, driver, input.reasoningEffort, ctx);
      enter("enable_connector");
      for (const connector of input.connectors) {
        await module.enableConnector(driver, connector.name, ctx);
      }
      enter("send");
      const sendingAt = now().toISOString();
      // A run stopped by now, by its step callback too, records nothing and
      // sends nothing.
      signal?.throwIfAborted();
      // Two runs on this turn can both have read no entry above. Only the one
      // whose claim records the send goes on to click it.
      const claimed = await input.journal.claim(input.turnKey, {
        state: "sending",
        at: sendingAt,
        ...journaledChat({ model, modelPinned, effort, chatStart }),
      });
      if (!claimed) {
        throw new RealUiError({
          kind: "send_ambiguous",
          step: "send",
          message:
            "Another attempt at this turn already sent the prompt or is sending it, so it was not sent again.",
        });
      }
      try {
        await input.beforeSend?.();
        signal?.throwIfAborted();
        await module.checkIdentity?.(driver, ctx);
        signal?.throwIfAborted();
      } catch (error) {
        // After entering send even a driver error may mean the click landed.
        await input.journal.notSent?.(input.turnKey);
        throw error;
      }
      sendUnconfirmed = true;
      const sent = await module.send(driver, input.prompt, ctx);
      conversationRef = sent.conversationRef;
      repliesBefore = sent.repliesBefore;
      await input.journal.write(input.turnKey, {
        state: "sent",
        at: sendingAt,
        ...(conversationRef ? { conversationUrl: conversationRef } : {}),
        ...journaledChat({ model, modelPinned, effort, chatStart, repliesBefore }),
      });
      sendUnconfirmed = false;
      if (!conversationRef) sentWithoutChatAt = sendingAt;
    }

    enter("reply");
    let approvalsAnswered = 0;
    let finishedSignals: string[] = [];
    let personHasBrowser = false;
    try {
      await module.waitFor(
        driver,
        async () => {
          try {
            const blocked = await module.blocker(driver);
            if (blocked) throw new RealUiError({ ...blocked, step: "reply" });
            if (await module.answerApproval(driver, selected)) {
              approvalsAnswered += 1;
              personHasBrowser = false;
              return false;
            }
            const state = await module.replySignals(
              driver,
              repliesBefore === undefined ? undefined : { repliesBefore },
            );
            finishedSignals = state.signals;
            personHasBrowser = false;
            return state.finished;
          } catch (error) {
            // A person took the browser in its pane, so nothing could be
            // read: the reply is neither finished nor failed. Wait for them
            // to hand it back, within the reply's own deadline.
            if (error instanceof PageDriverError && error.code === "person_has_browser") {
              personHasBrowser = true;
              return false;
            }
            throw error;
          }
        },
        {
          timeoutMs: input.replyTimeoutMs ?? REPLY_TIMEOUT_MS,
          intervalMs: REPLY_POLL_MS,
          signal,
          what: "the reply to finish",
        },
      );
    } catch (error) {
      if (personHasBrowser && error instanceof PageDriverError && error.code === "timeout") {
        throw new RealUiError({
          kind: "reply_timeout",
          step: "reply",
          message: "A person still had the browser when the reply's time ran out. Select Hand back, then run it again.",
        });
      }
      throw error;
    }
    conversationRef ??= await module.currentRef(driver);
    if (sentWithoutChatAt) {
      // With its chat and the send's own time, so a restart comes straight
      // back here rather than search and maybe stop as ambiguous.
      await input.journal.write(input.turnKey, {
        state: "sent",
        at: sentWithoutChatAt,
        conversationUrl: conversationRef,
        ...journaledChat({ model, modelPinned, effort, chatStart, repliesBefore }),
      });
    }

    enter("read_conversation");
    const conversation = await module.readConversation(
      driver,
      conversationRef,
      ctx,
    );
    return {
      account,
      conversation,
      approvalsAnswered,
      finishedSignals,
      resumed,
      ...(model ? { model } : {}),
      ...(modelPinned ? { modelPinned: true as const } : {}),
      ...(effort ? { effort } : {}),
      ...(chatStart ? { chatStart } : {}),
    };
  } catch (error) {
    const typed = asRealUiError(error, step);
    // Once the click may have happened, a page that reads as changed, or a
    // failure that says nothing about the page (the journal's own write, say),
    // may follow a prompt already sent: the turn ends as ambiguous. A failure
    // a person must act on, such as a sign-in, keeps its kind.
    const failure =
      sendUnconfirmed &&
      (typed.failure.kind === "page_changed" || typed.failure.kind === "driver")
        ? { ...typed.failure, kind: "send_ambiguous" as const }
        : typed.failure;
    throw new RealUiError(failure, typed.pendingStep ?? pending);
  }
}

/**
 * Reopens the conversation's own chat when there is one and the site still
 * has it, and otherwise opens a new chat. A module that can't reopen a chat
 * always opens a new one, which is no sign the earlier chat was gone.
 */
async function openChat<D, C extends TurnConversation>(
  module: TurnModule<D, C>,
  driver: D,
  conversationRef: string | undefined,
  ctx: { signal?: AbortSignal; timeoutMs: number },
): Promise<ChatStart> {
  if (conversationRef && module.openConversation) {
    if (await module.openConversation(driver, conversationRef, ctx)) return "continued";
    await module.openNewChat(driver, ctx);
    return "reopen_failed";
  }
  await module.openNewChat(driver, ctx);
  return "new";
}

/**
 * Sets a new chat to the run's model when the site offers it by name, and
 * says which model the chat has. A model the site has no name for (another
 * vendor's) leaves the chat as it opened, and the turn records that one; an
 * id of the site's own its catalog doesn't name stops the turn instead.
 */
async function chatModel<D, C extends TurnConversation>(
  module: TurnModule<D, C>,
  driver: D,
  modelId: string | undefined,
  ctx: { signal?: AbortSignal; timeoutMs: number },
): Promise<{ model?: string; pinned: boolean }> {
  const unknown = modelId ? module.unknownModelReason?.(modelId) : undefined;
  if (unknown) throw pageChanged("new_chat", unknown);
  if (!module.currentModel) return { pinned: false };
  const wanted = modelId ? module.modelNameFor?.(modelId) : undefined;
  if (wanted && module.selectModel) {
    await module.selectModel(driver, wanted, ctx);
    return { model: wanted, pinned: true };
  }
  const shown = await module.currentModel(driver);
  return { ...(shown ? { model: shown } : {}), pinned: false };
}

function journaledChat(chat: Omit<JournaledChat, "modelPinned"> & { modelPinned: boolean }): JournaledChat {
  return {
    ...(chat.model ? { model: chat.model } : {}),
    ...(chat.modelPinned ? { modelPinned: true as const } : {}),
    ...(chat.effort ? { effort: chat.effort } : {}),
    ...(chat.chatStart ? { chatStart: chat.chatStart } : {}),
    ...(chat.repliesBefore !== undefined ? { repliesBefore: chat.repliesBefore } : {}),
  };
}

/**
 * Sets a new chat to the run's effort where the module can, and says which
 * effort the chat has. A run that names none leaves the chat's own.
 */
async function chatEffort<D, C extends TurnConversation>(
  module: TurnModule<D, C>,
  driver: D,
  effort: ModelReasoningEffort | undefined,
  ctx: { signal?: AbortSignal; timeoutMs: number },
): Promise<string | undefined> {
  const wanted = effort ? module.effortNameFor?.(effort) : undefined;
  if (wanted && module.selectEffort) {
    await module.selectEffort(driver, wanted, ctx);
    return wanted;
  }
  return module.currentEffort?.(driver);
}

/** Every failure of a turn as a typed failure of the step it happened in. */
export function asRealUiError(error: unknown, step: RealUiStep): RealUiError {
  if (error instanceof RealUiError) return error;
  if (error instanceof PageDriverError) {
    if (error.code === "timeout" && step === "reply") {
      return new RealUiError({ kind: "reply_timeout", step, message: error.message });
    }
    if (error.code === "unknown_outcome" && step === "send") {
      return new RealUiError({ kind: "send_ambiguous", step, message: error.message });
    }
    if (error.code === "not_found" || error.code === "timeout") {
      return new RealUiError({ kind: "page_changed", step, message: error.message });
    }
    return new RealUiError({ kind: "driver", step, message: error.message });
  }
  const message = error instanceof Error ? error.message : String(error);
  return new RealUiError({ kind: "driver", step, message });
}
