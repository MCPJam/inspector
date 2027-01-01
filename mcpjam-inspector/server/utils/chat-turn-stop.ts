import type { Context } from "hono";
import { z } from "zod";
import { readRequestTrace } from "./request-trace.js";

// Before the wall timer is armed only the request can abort. The signal
// identifies a disconnect, not who was responsible for the failed turn.
const stop = z.union([
  z.strictObject({
    chatStopSource: z.literal("request_aborted"),
    chatStopPhase: z.literal("setup"),
  }),
  z.strictObject({
    chatStopSource: z.enum(["request_aborted", "turn_deadline"]),
    chatStopPhase: z.enum([
      "connect",
      "list_tools",
      "prepare",
      "engine",
      "finalize",
    ]),
    chatBudgetMs: z.union([z.literal(90_000), z.literal(150_000)]),
  }),
]);

type Stop = z.infer<typeof stop>;
type Snapshot = {
  chatStopSource: Stop["chatStopSource"];
  chatStopPhase: Stop["chatStopPhase"];
  chatBudgetMs?: number;
};
const terminal = new WeakMap<object, Snapshot>();

export class ChatTurnStop {
  phase: Stop["chatStopPhase"] = "setup";
  private budget?: number;
  private first?: Snapshot;

  arm(ms: number) {
    this.budget = ms;
    this.phase = "connect";
  }

  observe(source: Stop["chatStopSource"]) {
    this.first ??= {
      chatStopSource: source,
      chatStopPhase: this.phase,
      ...(this.budget !== undefined ? { chatBudgetMs: this.budget } : {}),
    };
  }

  // A delivered harness answer can have an aborted signal too. Only the
  // explicit TURN_TIMEOUT response attaches the snapshot to the local root.
  recordTimeout(c: Context) {
    const context = c.var.requestLogContext;
    const trace = context && readRequestTrace(context);
    if (this.first && trace) terminal.set(trace, this.first);
  }
}

export function readChatTurnStop(trace: object, row: Record<string, unknown>) {
  if (
    row.event === "http.request.failed" &&
    row.method === "POST" &&
    (row.route === "/api/v1/chat-sessions/messages" ||
      row.route === "/api/v1/chat-sessions/turns/:turnId/approvals" ||
      row.route === "/api/v1/chat-sessions/turns/:turnId/inputs") &&
    row.statusCode === 504 &&
    row.errorCode === "TIMEOUT"
  ) {
    const first = terminal.get(trace);
    if (!first) return;
    const result = stop.safeParse(first);
    if (result.success) return result.data;
  }
}
