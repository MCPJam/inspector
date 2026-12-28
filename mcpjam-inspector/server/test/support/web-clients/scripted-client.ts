import {
  createMemorySendJournal,
  driveClientTurn,
  type SendJournal,
} from "../../../utils/harness/real-ui/drive-turn.js";
import type {
  RealUiStep,
  TurnConversation,
  TurnModule,
} from "../../../utils/harness/real-ui/page-module.js";
import { PageDriverError } from "../../../utils/harness/real-ui/page-driver.js";

export class FixtureClock {
  private time = 0;
  now = () => new Date(this.time);
  advance(ms: number) {
    if (!Number.isFinite(ms) || ms < 0)
      throw new RangeError("Invalid interval");
    this.time += ms;
  }
}

export class ScriptedClient {
  readonly clock = new FixtureClock();
  readonly commands: string[] = [];
  readonly steps: RealUiStep[] = [];
  readonly observations: {
    attemptId: string;
    receiptId: string;
    conversationId: string;
  }[] = [];
  readonly chats = new Map<string, TurnConversation>();
  readonly expected = { target: "fixture", generation: 1 };
  actual = { ...this.expected };
  recording = false;
  disconnectAfterDispatch = false;
  dispatch?: (prompt: string) => Promise<void>;
  replyReady = true;
  active = "";
  private sequence = 0;
  private journal = createMemorySendJournal();

  constructor(readonly attemptId: string) {}

  check() {
    if (
      this.actual.target !== this.expected.target ||
      this.actual.generation !== this.expected.generation
    )
      throw new Error("Client identity changed");
  }

  command(name: string) {
    this.check();
    this.commands.push(name);
  }

  open() {
    this.command("open");
    this.active = this.attemptId + ":chat:" + ++this.sequence;
  }

  async run(
    options: {
      signal?: AbortSignal;
      prompt?: string;
      beforeSend?: () => void | Promise<void>;
      onStep?: (step: RealUiStep) => void;
      journal?: SendJournal;
    } = {},
  ) {
    if (this.recording) throw new Error("Attempt already running");
    this.recording = true;
    try {
      return await driveClientTurn({
        driver: this,
        module: scriptedModule,
        turnKey: this.attemptId,
        now: this.clock.now,
        journal: options.journal ?? this.journal,
        signal: options.signal,
        beforeSend: options.beforeSend,
        connectors: [{ name: "echo", url: "https://fixture.invalid/echo" }],
        prompt: options.prompt ?? "Echo a test marker",
        replyTimeoutMs: 1000,
        onStep: (step) => {
          this.steps.push(step);
          options.onStep?.(step);
        },
      });
    } finally {
      this.recording = false;
    }
  }
}

const scriptedModule: TurnModule<ScriptedClient, TurnConversation> = {
  async checkIdentity(client) {
    client.check();
  },
  async signedIn() {
    return {};
  },
  async blocker() {
    return undefined;
  },
  async ensureConnector(client) {
    client.command("ensure");
  },
  async openNewChat(client) {
    client.open();
  },
  async enableConnector(client) {
    client.command("enable");
  },
  async send(client, prompt) {
    client.command("dispatch");
    await client.dispatch?.(prompt);
    const conversationId = client.active;
    const receiptId = conversationId + ":receipt";
    client.chats.set(conversationId, {
      conversationId,
      userPrompt: prompt,
      replyText: "test marker",
      toolCalls: [{ toolName: "echo", toolUseId: receiptId }],
    });
    client.observations.push({
      attemptId: client.attemptId,
      receiptId,
      conversationId,
    });
    if (client.disconnectAfterDispatch) throw new Error("Disconnected");
    return {};
  },
  async findSent(client, prompt) {
    const chat = client.chats.get(client.active);
    return chat?.userPrompt === prompt
      ? { conversationRef: chat.conversationId }
      : undefined;
  },
  async currentRef(client) {
    return client.active;
  },
  async resume(client, ref) {
    if (!client.chats.has(ref)) throw new Error("Missing chat");
    client.command("resume");
    client.active = ref;
  },
  async waitFor(
    client,
    condition,
    { timeoutMs, intervalMs = 1, signal, what },
  ) {
    const deadline = client.clock.now().getTime() + timeoutMs;
    while (true) {
      signal?.throwIfAborted();
      if (await condition()) return;
      if (client.clock.now().getTime() >= deadline)
        throw new PageDriverError("timeout", what);
      client.clock.advance(intervalMs);
    }
  },
  async answerApproval() {
    return false;
  },
  async replySignals(client) {
    return {
      finished: client.replyReady,
      signals: client.replyReady ? ["saved"] : [],
    };
  },
  async readConversation(client, ref) {
    const chat = client.chats.get(ref);
    if (!chat) throw new Error("Missing chat");
    return chat;
  },
};
