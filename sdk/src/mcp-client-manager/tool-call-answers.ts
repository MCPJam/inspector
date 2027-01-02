import type { RpcLogEvent } from "./types.js";

/**
 * What came off one server's wire since a call started. The manager cannot tie
 * a frame to a call, so this is matched by server and time: an answer to
 * another call on the same server in the same window counts too.
 */
export type McpCallWire = {
  /** Integer codes of error answers from this server, any method. */
  errorCodes: ReadonlySet<number>;
  toolRequestSent: boolean;
  toolResultArrived: boolean;
};

type ServerAnswers = {
  errorCodeAt: Map<number, number>;
  toolSentAt: Map<string, number>;
  toolResultAt: Map<string, number>;
};

/** Distinct codes or tool names kept per server; the oldest go first. */
const MAX_KEYS = 1_024;
const MAX_PENDING = 512;

function stamp<K>(times: Map<K, number>, key: K, at: number): void {
  times.delete(key);
  times.set(key, at);
  if (times.size > MAX_KEYS) {
    const oldest = times.keys().next().value;
    if (oldest !== undefined) times.delete(oldest);
  }
}

/**
 * Sees every frame before the client does, on both `executeTool` paths. It
 * keeps the last arrival time of each error code and of each tool's request
 * and result, so memory grows with distinct codes and tool names, not with
 * frames, and a long call among many others keeps its own answer.
 */
export class ToolCallAnswers {
  private servers = new Map<string, ServerAnswers>();
  /** `tools/call` ids awaiting an answer, to the tool they named. */
  private pending = new Map<string, string>();

  constructor(private readonly now: () => number = Date.now) {}

  clear(serverId: string): void {
    this.servers.delete(serverId);
  }

  /** Never throws: a frame it cannot read clears that server's record. */
  observe(event: RpcLogEvent): void {
    try {
      this.record(event);
    } catch {
      this.clear(event.serverId);
    }
  }

  private record(event: RpcLogEvent): void {
    const message = event.message as {
      id?: unknown;
      method?: unknown;
      params?: { name?: unknown };
      result?: unknown;
      error?: { code?: unknown };
    } | null;
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      return;
    }
    const at = this.now();
    const answers = this.answersFor(event.serverId);
    const key =
      message.id == null
        ? undefined
        : JSON.stringify([event.serverId, typeof message.id, message.id]);
    if (event.direction === "send") {
      if (key === undefined || typeof message.method !== "string") return;
      // An id another method reuses no longer names a tool call.
      this.pending.delete(key);
      const name = message.params?.name;
      if (message.method !== "tools/call" || typeof name !== "string") return;
      stamp(answers.toolSentAt, name, at);
      this.pending.set(key, name);
      if (this.pending.size > MAX_PENDING) {
        const oldest = this.pending.keys().next().value;
        if (oldest !== undefined) this.pending.delete(oldest);
      }
      return;
    }
    if (message.method !== undefined) return;
    const tool = key === undefined ? undefined : this.pending.get(key);
    if (key !== undefined) this.pending.delete(key);
    const code = message.error?.code;
    if (typeof code === "number" && Number.isInteger(code)) {
      stamp(answers.errorCodeAt, code, at);
    }
    if (tool !== undefined && message.result !== undefined) {
      stamp(answers.toolResultAt, tool, at);
    }
  }

  since(serverId: string, toolName: string, startedAt: number): McpCallWire {
    const answers = this.servers.get(serverId);
    const errorCodes = new Set<number>();
    for (const [code, at] of answers?.errorCodeAt ?? []) {
      if (at >= startedAt) errorCodes.add(code);
    }
    const after = (at: number | undefined) =>
      at !== undefined && at >= startedAt;
    return {
      errorCodes,
      toolRequestSent: after(answers?.toolSentAt.get(toolName)),
      toolResultArrived: after(answers?.toolResultAt.get(toolName)),
    };
  }

  private answersFor(serverId: string): ServerAnswers {
    let answers = this.servers.get(serverId);
    if (!answers) {
      answers = {
        errorCodeAt: new Map(),
        toolSentAt: new Map(),
        toolResultAt: new Map(),
      };
      this.servers.set(serverId, answers);
    }
    return answers;
  }
}
