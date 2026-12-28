/**
 * What an iteration's Apps and forms add to its evidence, and how each turn's
 * share reaches that turn's recorded evidence, the blob the goal judge reads.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ConvexHttpClient } from "convex/browser";
import type { ModelMessage } from "ai";
import {
  appEvidenceOf,
  OPENAI_MCP_EXTENSIONS_VERSION,
  VIEW_CONTEXT_TURN_MAX_BYTES,
  viewContextEntries,
} from "../app-evidence.js";
import { createClientDecisionLog } from "../client-decisions.js";
import { persistEvalTraceFanout } from "../persist-eval-trace.js";
import type { InputExchange } from "../../../../shared/eval-input-exchange.js";

const context = (instanceId: string, text: string, more: Record<string, unknown> = {}) => ({
  instanceId,
  generation: 1,
  updateId: `u-${instanceId}`,
  content: [{ type: "text", text }],
  ...more,
});
const entries = (contexts: ReturnType<typeof context>[], scrub = <T,>(value: T) => value) =>
  viewContextEntries({
    promptIndex: 2,
    contexts,
    toolNameOf: (id) => ({ "app-1": "show_parts", "app-2": "show_map" })[id],
    scrub,
  });

describe("view context", () => {
  it("keeps what each view added, without MCPJam's own opening line", () => {
    const image = { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" };
    expect(
      entries([
        context("app-1", "Selected part: bolt", { structuredContent: { picked: "bolt" } }),
        { ...context("app-2", "Map"), content: [image] },
        { ...context("app-3", ""), content: [] },
      ]),
    ).toEqual([
      { promptIndex: 2, toolName: "show_parts", text: 'Selected part: bolt\n{"picked":"bolt"}' },
      { promptIndex: 2, toolName: "show_map", text: "[image]" },
    ]);
  });

  it("keeps 16 KB a request over all its views and marks what it cut", () => {
    const big = "é".repeat(VIEW_CONTEXT_TURN_MAX_BYTES / 2 - 10);
    const [first, second, third] = entries([context("app-1", big), context("app-2", "x".repeat(100)), context("app-3", "late")]);
    expect(first).toEqual({ promptIndex: 2, toolName: "show_parts", text: big });
    expect(second).toMatchObject({ toolName: "show_map", text: "x".repeat(20), truncated: true });
    expect(third).toEqual({ promptIndex: 2, text: "", truncated: true });
    const total = [first, second, third].reduce((sum, entry) => sum + Buffer.byteLength(entry!.text), 0);
    expect(total).toBe(VIEW_CONTEXT_TURN_MAX_BYTES);
  });

  it("keeps a protected secret's placeholder, as the model got it", () => {
    const scrub = <T,>(value: T) => (typeof value === "string" ? value.replaceAll("hunter2", "{{secret:PIN}}") : value) as T;
    expect(entries([context("app-1", "PIN hunter2")], scrub)[0]?.text).toBe("PIN {{secret:PIN}}");
  });
});

describe("form answers", () => {
  const exchange = (more: Partial<InputExchange>): InputExchange => ({
    kind: "question",
    server: "parts",
    tool: "order_part",
    message: "Confirm the order",
    mode: "form",
    action: "accept",
    ...more,
  });

  it("records each question with its turn, action and the values sent, credentials redacted", () => {
    const log = createClientDecisionLog();
    log.setActiveStep("order", 1);
    log.question(exchange({
      content: {
        quantity: 3,
        api_key: "{{secret:PARTS_KEY}}",
        password: "hunter2",
        note: "use token ghp_abcdefghijklmnopqrstuvwxyz0123456789",
        "配送": ["express"],
      },
      replyIndex: 0,
    }), 5);
    log.setActiveStep("cancel", 2);
    log.question(exchange({ action: "decline", message: "Bearer sk-abcdefghijklmnopqrstuvwx in the question" }), 5);
    log.question({ kind: "model_request", message: "Summarize", action: "answered" }, 5);

    expect(appEvidenceOf([], log.questions)?.questions).toEqual([
      {
        promptIndex: 1,
        server: "parts",
        tool: "order_part",
        message: "Confirm the order",
        mode: "form",
        action: "accept",
        fields: [
          { name: "quantity", value: 3 },
          { name: "api_key", value: "{{secret:PARTS_KEY}}" },
          { name: "password", value: "{{secret:?}}" },
          { name: "note", value: "{{secret:?}}" },
          { name: "配送", value: ["express"] },
        ],
      },
      {
        promptIndex: 2,
        server: "parts",
        tool: "order_part",
        message: "Bearer [redacted] in the question",
        mode: "form",
        action: "decline",
      },
    ]);
  });

  it("is nothing when the iteration had no App context and no questions", () => {
    expect(appEvidenceOf([], createClientDecisionLog().questions)).toBeUndefined();
  });
});

describe("the extensions version", () => {
  it("is the version the Inspector pins", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../../../package.json", import.meta.url), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(OPENAI_MCP_EXTENSIONS_VERSION).toBe(pkg.dependencies["@openai/mcp-extensions"]);
  });
});

describe("persistEvalTraceFanout — App evidence", () => {
  function backend() {
    const turns: Record<string, unknown>[] = [];
    const action = vi.fn(async (_ref: string, args: Record<string, unknown>) => {
      turns.push(args.turn as Record<string, unknown>);
      return { skipped: false };
    });
    return { client: { action } as unknown as ConvexHttpClient, turns };
  }

  it("writes each turn's share into that turn's recorded evidence, with the extensions version", async () => {
    const { client, turns } = backend();
    const log = createClientDecisionLog();
    log.setActiveStep("ask", 0);
    log.question({ kind: "question", message: "Which part?", mode: "form", action: "accept", content: { $part: "bolt" } }, 1);
    const evidence = appEvidenceOf([
      { promptIndex: 1, toolName: "show_parts", text: "Selected part: bolt" },
      // A turn the trace didn't write goes with the last one.
      { promptIndex: 7, text: "Late context" },
    ], log.questions);

    await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter-1",
      messages: [0, 1, 2].flatMap((i) => [
        { role: "user", content: `q${i}` } as ModelMessage,
        { role: "assistant", content: `a${i}` } as ModelMessage,
      ]),
      spans: [0, 1, 2].map((promptIndex) => ({ id: `s${promptIndex}`, name: "step", category: "step" as const, startMs: 0, endMs: 1, promptIndex })),
      prompts: undefined,
      appEvidence: evidence,
    });

    const packages = { "@openai/mcp-extensions": "0.2.2" };
    expect(turns[0]?.recordedEvidence).toEqual({
      appEvidence: {
        packages,
        questions: [{ promptIndex: 0, message: "Which part?", mode: "form", action: "accept", fields: [{ name: "$part", value: "bolt" }] }],
      },
    });
    expect(turns[1]?.recordedEvidence).toEqual({
      appEvidence: { packages, viewContext: [{ promptIndex: 1, toolName: "show_parts", text: "Selected part: bolt" }] },
    });
    expect(turns[2]?.recordedEvidence).toEqual({
      appEvidence: { packages, viewContext: [{ promptIndex: 7, text: "Late context" }] },
    });
  });
});

describe("persistEvalTraceFanout — a run without App evidence", () => {
  it("writes no recorded evidence", async () => {
    const turns: Record<string, unknown>[] = [];
    const client = { action: vi.fn(async (_ref: string, args: Record<string, unknown>) => {
      turns.push(args.turn as Record<string, unknown>);
      return { skipped: false };
    }) } as unknown as ConvexHttpClient;
    await persistEvalTraceFanout({
      convexClient: client,
      iterationId: "iter-1",
      messages: [{ role: "user", content: "q" } as ModelMessage],
      spans: [],
      prompts: undefined,
      appEvidence: appEvidenceOf([], []),
    });
    expect(turns).toHaveLength(1);
    expect(turns[0]).not.toHaveProperty("recordedEvidence");
  });
});
