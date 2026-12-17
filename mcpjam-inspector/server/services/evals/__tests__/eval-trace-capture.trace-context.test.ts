import { afterEach, describe, expect, it, vi } from "vitest";
import { toolCallMetadataOf, withToolCallMetadata } from "@mcpjam/sdk";
import {
  createAiSdkEvalTraceContext,
  finalizeAiSdkTraceOnFailure,
  registerAiSdkPrepareStep,
  wrapBackendToolsForTrace,
  wrapToolSetForEvalTrace,
} from "../eval-trace-capture";
import { bindToolTraceContext } from "../../trace-context/tool-trace-context";
import {
  markServerVerifiedApproval,
  requiresServerVerifiedApproval,
} from "../../../utils/tool-approval-token";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import { deriveSpanId, deriveTraceId } from "@/shared/trace-identity";

const SESSION = "cs_1";
const TURN = "trace_turn_1";
const traceparentFor = bindToolTraceContext(
  { chatSessionId: SESSION, scheme: "turn" },
  { turnId: TURN },
);

/** The value the exporter's ids give for a span stored under `localSpanId`. */
async function expected(localSpanId: string): Promise<string> {
  const seed = { scheme: "turn" as const, turnId: TURN };
  return `00-${await deriveTraceId(SESSION, seed)}-${await deriveSpanId(SESSION, seed, localSpanId)}-01`;
}

const OUTER = "00-11111111111111111111111111111111-2222222222222222-01";

/** Tools that record the options each execute received. */
function tools(seen: Record<string, unknown>, opts: { hang?: boolean } = {}) {
  const make = (name: string, extra: Record<string, unknown>) => ({
    description: name,
    inputSchema: {},
    ...extra,
    execute: async (_input: unknown, options: unknown) => {
      seen[name] = options;
      if (opts.hang) return new Promise(() => {});
      return { content: [{ type: "text", text: "ok" }] };
    },
  });
  return {
    echo_meta: make("echo_meta", { _serverId: "srv_1" }),
    loadSkill: make("loadSkill", { _toolOrigin: "builtin" }),
  };
}

afterEach(() => vi.restoreAllMocks());

describe("trace context in the direct engine's wrapper", () => {
  function wrapped(seen: Record<string, unknown>, opts?: { hang?: boolean }) {
    const ctx = createAiSdkEvalTraceContext(1_000);
    ctx.traceparentFor = traceparentFor;
    registerAiSdkPrepareStep(ctx, 0);
    return {
      ctx,
      tools: wrapToolSetForEvalTrace(tools(seen, opts), ctx) as any,
    };
  }

  it("an MCP call is sent the value of its own span, and the span stores it", async () => {
    const seen: Record<string, unknown> = {};
    const { ctx, tools: t } = wrapped(seen);
    await t.echo_meta.execute({}, { toolCallId: "c1", messages: [] });
    const value = await expected("tool-c1");
    expect(toolCallMetadataOf(seen.echo_meta)).toEqual({ traceparent: value });
    expect(seen.echo_meta).toMatchObject({ toolCallId: "c1" });
    const span = ctx.recordedSpans.find((s) => s.id === "tool-c1")!;
    expect((span as EvalTraceSpan & { traceparent?: string }).traceparent).toBe(
      value,
    );
  });

  it("a built-in tool is sent none, and its span stores none", async () => {
    const seen: Record<string, unknown> = {};
    const { ctx, tools: t } = wrapped(seen);
    const options = { toolCallId: "c2", messages: [] };
    await t.loadSkill.execute({}, options);
    expect(seen.loadSkill).toBe(options);
    expect(
      ctx.recordedSpans.find((s) => s.id === "tool-c2"),
    ).not.toHaveProperty("traceparent");
  });

  it("a call that already carries a value is left alone, and its span stores none", async () => {
    const seen: Record<string, unknown> = {};
    const { ctx, tools: t } = wrapped(seen);
    const options = withToolCallMetadata(
      { toolCallId: "c3", messages: [] },
      { traceparent: OUTER },
    );
    await t.echo_meta.execute({}, options);
    expect(seen.echo_meta).toBe(options);
    expect(
      ctx.recordedSpans.find((s) => s.id === "tool-c3"),
    ).not.toHaveProperty("traceparent");
  });

  it("a turn failing mid-call keeps the value on the open call's span", async () => {
    const seen: Record<string, unknown> = {};
    const { ctx, tools: t } = wrapped(seen, { hang: true });
    void t.echo_meta.execute({}, { toolCallId: "c4", messages: [] });
    await vi.waitFor(() => expect(seen.echo_meta).toBeDefined());
    finalizeAiSdkTraceOnFailure(ctx, 2_000, {
      completedStepCount: 0,
      lastStepEndedAt: 1_000,
    });
    const span = ctx.recordedSpans.find((s) => s.id === "tool-c4")!;
    expect(span.status).toBe("error");
    expect((span as EvalTraceSpan & { traceparent?: string }).traceparent).toBe(
      await expected("tool-c4"),
    );
  });

  it("a turn failing while the call's value is computed keeps the call", async () => {
    const seen: Record<string, unknown> = {};
    const { ctx, tools: t } = wrapped(seen);
    let computed!: () => void;
    const computing = new Promise<void>((resolve) => (computed = resolve));
    ctx.traceparentFor = async (call) => {
      await computing;
      return traceparentFor(call);
    };
    const call = t.echo_meta.execute({}, { toolCallId: "c6", messages: [] });
    finalizeAiSdkTraceOnFailure(ctx, 2_000, {
      completedStepCount: 0,
      lastStepEndedAt: 1_000,
    });
    expect(ctx.recordedSpans.find((s) => s.id === "tool-c6")).toMatchObject({
      status: "error",
    });
    computed();
    await call;
    // The value the server got names the span the failed turn recorded.
    expect(toolCallMetadataOf(seen.echo_meta)).toEqual({
      traceparent: await expected("tool-c6"),
    });
  });

  it("with no binding, the options reach the tool unchanged", async () => {
    const seen: Record<string, unknown> = {};
    const ctx = createAiSdkEvalTraceContext(1_000);
    registerAiSdkPrepareStep(ctx, 0);
    const t = wrapToolSetForEvalTrace(tools(seen), ctx) as any;
    const options = { toolCallId: "c5", messages: [] };
    await t.echo_meta.execute({}, options);
    expect(seen.echo_meta).toBe(options);
  });
});

describe("trace context in the hosted engine's wrapper", () => {
  function wrapped(
    seen: Record<string, unknown>,
    bound: typeof traceparentFor | null = traceparentFor,
  ) {
    const spans: EvalTraceSpan[] = [];
    const t = wrapBackendToolsForTrace(tools(seen), {
      runStartedAt: 1_000,
      promptIndex: 2,
      stepIndex: 0,
      spans,
      traceparentFor: bound ?? undefined,
    }) as any;
    return { spans, tools: t };
  }

  it("an MCP call is sent the value of its backend-tool span, and the span stores it", async () => {
    const seen: Record<string, unknown> = {};
    const { spans, tools: t } = wrapped(seen);
    await t.echo_meta.execute({}, { toolCallId: "c1", messages: [] });
    const value = await expected("backend-tool-c1");
    expect(toolCallMetadataOf(seen.echo_meta)).toEqual({ traceparent: value });
    const span = spans.find((s) => s.id === "backend-tool-c1")!;
    expect((span as EvalTraceSpan & { traceparent?: string }).traceparent).toBe(
      value,
    );
  });

  it("a built-in tool is sent none", async () => {
    const seen: Record<string, unknown> = {};
    const { spans, tools: t } = wrapped(seen);
    const options = { toolCallId: "c2", messages: [] };
    await t.loadSkill.execute({}, options);
    expect(seen.loadSkill).toBe(options);
    expect(spans.find((s) => s.id === "backend-tool-c2")).not.toHaveProperty(
      "traceparent",
    );
  });

  it("an inner wrapper with no binding stores none for a call the outer one sent (K13)", async () => {
    const seen: Record<string, unknown> = {};
    const outerSpans: EvalTraceSpan[] = [];
    const inner = wrapped(seen, null);
    const outer = wrapBackendToolsForTrace(inner.tools, {
      runStartedAt: 1_000,
      promptIndex: 2,
      stepIndex: 0,
      spans: outerSpans,
      traceparentFor,
    }) as any;
    await outer.echo_meta.execute({}, { toolCallId: "c3", messages: [] });
    const value = await expected("backend-tool-c3");
    expect(toolCallMetadataOf(seen.echo_meta)).toEqual({ traceparent: value });
    expect(outerSpans.find((s) => s.id === "backend-tool-c3")).toMatchObject({
      traceparent: value,
    });
    expect(
      inner.spans.find((s) => s.id === "backend-tool-c3"),
    ).not.toHaveProperty("traceparent");
  });

  it("a call with no id uses the fallback id in its span and its value", async () => {
    vi.spyOn(Date, "now").mockReturnValue(5_000);
    const seen: Record<string, unknown> = {};
    const { spans, tools: t } = wrapped(seen);
    await t.echo_meta.execute({});
    const id = "backend-tool-backend-tool-0-5000";
    expect(spans.find((s) => s.category === "tool")!.id).toBe(id);
    expect(toolCallMetadataOf(seen.echo_meta)).toEqual({
      traceparent: await expected(id),
    });
  });

  // An approved call runs through this wrapper, and its approval is checked
  // on the wrapped entry.
  it("keeps the mark that makes a tool's approval verify", () => {
    const t = wrapBackendToolsForTrace(
      { gated: markServerVerifiedApproval({ execute: async () => ({}) }) },
      { runStartedAt: 1_000, promptIndex: 0, stepIndex: 0, spans: [] },
    );
    expect(requiresServerVerifiedApproval(t.gated)).toBe(true);
  });

  it("with no binding and no options, the tool gets no options", async () => {
    const seen: Record<string, unknown> = {};
    const { tools: t } = wrapped(seen, null);
    await t.echo_meta.execute({});
    expect(seen.echo_meta).toBeUndefined();
  });
});
