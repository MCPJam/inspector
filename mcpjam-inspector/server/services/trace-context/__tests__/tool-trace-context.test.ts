import { describe, expect, it, vi } from "vitest";
import { toolCallMetadataOf, withToolCallMetadata } from "@mcpjam/sdk";
import {
  attachToolTraceContext,
  bindToolTraceContext,
  planEvalToolTraceContext,
  planToolTraceContext,
} from "../tool-trace-context";
import { logger } from "../../../utils/logger.js";

// KES-1097's vectors (shared/__tests__/fixtures/trace-identity-parity-fixtures.json).
const TURN = "trace_turn_1700000000000_abc123";
const TURN_VALUE = "00-0314779cfdca14a9f7277cd4e3c053b5-f6a66155ff235b33-01";
const POSITION_VALUE =
  "00-f6c3dbd900003fb8440f50eba63142d0-769947bd78a38198-01";

const saved = { chatSessionId: "cs_golden_1", scheme: "turn" as const };

describe("planToolTraceContext", () => {
  it("plans a turn the switch, the client and the save all allow", () => {
    expect(
      planToolTraceContext({ enabled: true, hostSends: true, savedAs: saved }),
    ).toEqual(saved);
  });

  it.each([
    ["the switch is off", { enabled: false, hostSends: true, savedAs: saved }],
    [
      "the client sets nothing",
      { enabled: true, hostSends: undefined, savedAs: saved },
    ],
    [
      "the client does not send",
      { enabled: true, hostSends: false, savedAs: saved },
    ],
    [
      "the turn will not be saved",
      { enabled: true, hostSends: true, savedAs: undefined },
    ],
  ])("plans nothing when %s", (_label, input) => {
    expect(planToolTraceContext(input)).toBeUndefined();
  });
});

describe("bindToolTraceContext", () => {
  it("binds nothing without a plan", () => {
    expect(bindToolTraceContext(undefined, { turnId: TURN })).toBeUndefined();
  });

  it("a chat turn derives by turn: the span's prompt index plays no part", async () => {
    const valueFor = bindToolTraceContext(saved, { turnId: TURN })!;
    for (const promptIndex of [0, 3]) {
      expect(await valueFor({ localSpanId: "tool-call_w", promptIndex })).toBe(
        TURN_VALUE,
      );
    }
  });

  it("an eval iteration derives by the span's own position", async () => {
    const valueFor = bindToolTraceContext(
      { chatSessionId: "cs_golden_1", scheme: "position" },
      { turnId: "ignored" },
    )!;
    expect(await valueFor({ localSpanId: "tool-call_w", promptIndex: 0 })).toBe(
      POSITION_VALUE,
    );
  });
});

describe("attachToolTraceContext", () => {
  const valueFor = bindToolTraceContext(saved, { turnId: TURN });
  const call = {
    localSpanId: "tool-call_w",
    promptIndex: 0,
    toolOrigin: "mcp" as const,
  };
  const options = { toolCallId: "call_w", messages: [] };

  it("attaches the value to an MCP call's options and reports it", async () => {
    const out = await attachToolTraceContext(valueFor, call, options);
    expect(out.traceparent).toBe(TURN_VALUE);
    expect(out.options).not.toBe(options);
    expect(out.options).toMatchObject(options);
    expect(toolCallMetadataOf(out.options)).toEqual({
      traceparent: TURN_VALUE,
    });
  });

  it.each([
    ["no binding", undefined, call],
    ["a built-in tool", valueFor, { ...call, toolOrigin: "builtin" as const }],
    [
      "a provider's native tool",
      valueFor,
      { ...call, toolOrigin: "native" as const },
    ],
  ])("leaves the options alone with %s", async (_label, bound, input) => {
    const out = await attachToolTraceContext(bound, input, options);
    expect(out).toEqual({ options });
    expect(out.options).toBe(options);
  });

  it("leaves a call that already carries a value alone: the outer wrapper sent it", async () => {
    const outer = withToolCallMetadata(options, {
      traceparent: "00-11111111111111111111111111111111-2222222222222222-01",
    });
    const out = await attachToolTraceContext(valueFor, call, outer);
    expect(out).toEqual({ options: outer });
  });

  it("proceeds without a value it cannot compute, and logs it", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const failing = vi.fn(async () => {
      throw new Error("no digest");
    });
    expect(await attachToolTraceContext(failing, call, options)).toEqual({
      options,
    });
    const malformed = vi.fn(async () => "00-not-a-traceparent-01");
    expect(await attachToolTraceContext(malformed, call, options)).toEqual({
      options,
    });
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});

describe("planEvalToolTraceContext", () => {
  it("plans an iteration's rows under eval_{iterationId}, by position", () => {
    expect(
      planEvalToolTraceContext({
        enabled: true,
        host: null,
        iterationId: "it_1",
      }),
    ).toEqual({ chatSessionId: "eval_it_1", scheme: "position" });
  });

  it.each([
    [
      "the iteration has no id",
      { enabled: true, host: null, iterationId: undefined },
    ],
    ["the switch is off", { enabled: false, host: null, iterationId: "it_1" }],
    [
      "the suite's client is a harness",
      { enabled: true, host: { harness: "claude-code" }, iterationId: "it_1" },
    ],
    [
      "the suite's client saves no setting",
      {
        enabled: true,
        host: { mcpProfile: { profileVersion: 1 } },
        iterationId: "it_1",
      },
    ],
  ])("plans nothing when %s", (_label, input) => {
    expect(planEvalToolTraceContext(input)).toBeUndefined();
  });
});
