/**
 * Span provenance.
 *
 * The claim each stamped span makes has to be exactly as strong as what the
 * merge actually established — no stronger. The sharpest case is
 * `wireCorroborated: false`: on a complete turn it means "the proxy never saw
 * this call", and on an incomplete one it would mean "we could not look".
 * Those are different facts, and only one of them is evidence of a
 * hallucination.
 */
import { describe, expect, test, vi } from "vitest";
import { canonicalJson } from "@mcpjam/sdk/contract";

// The real comparison, watched: a schema over the checker's cap must never
// reach it.
vi.mock("@mcpjam/sdk/contract", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mcpjam/sdk/contract")>();
  return { ...actual, canonicalJson: vi.fn(actual.canonicalJson) };
});
import type { EvalTraceSpan } from "@/shared/eval-trace";
import type { ConnectionsByServerId, MCPClientManager } from "@mcpjam/sdk";
import { setManagerConnections } from "../../../utils/mcp-connections.js";
import {
  annotateSpansWithEvidence,
  listedInputSchemaFrom,
} from "../harness-evidence-spans";
import type { CanonicalMcpCall, MergeResult } from "../harness-evidence-merge";

function toolSpan(over: Partial<EvalTraceSpan> = {}): EvalTraceSpan {
  return {
    id: "span-1",
    name: "search",
    category: "tool",
    startMs: 0,
    endMs: 10,
    toolCallId: "toolu_1",
    toolName: "search",
    serverId: "server-1",
    ...over,
  } as EvalTraceSpan;
}

function call(requestId: string): CanonicalMcpCall {
  return {
    requestId,
    serverId: "server-1",
    toolName: "search",
    arguments: {},
    response: {},
    outcomeKind: "success",
    startedAtMs: 0,
    settledAtMs: 1,
  };
}

function mergeResult(over: Partial<MergeResult> = {}): MergeResult {
  return {
    completeness: { status: "complete" },
    canonicalCalls: [],
    matchedByToolCallId: new Map(),
    wireOnlyCalls: [],
    narrationOnlyToolCallIds: new Set(),
    ...over,
  };
}

describe("a matched call", () => {
  test("keeps its narrated output and gains corroboration plus the join key", () => {
    const [span] = annotateSpansWithEvidence(
      [toolSpan()],
      mergeResult({
        matchedByToolCallId: new Map([["toolu_1", call("req-1")]]),
      }),
    );

    expect(span).toMatchObject({
      // The model still saw the narrated output; the wire adds the raw result
      // behind it, not a different output.
      outputSource: "narration",
      wireCorroborated: true,
      evidenceRequestId: "req-1",
      evidenceStatus: "complete",
    });
  });
});

describe("a matched call the tool answered with an error result", () => {
  const schema = {
    type: "object",
    properties: { limit: { type: "integer", maximum: 100 } },
  };
  const failed = (over: Partial<CanonicalMcpCall>): CanonicalMcpCall => ({
    ...call("req-1"),
    arguments: { limit: "500" },
    response: { isError: true, content: [{ type: "text", text: "failed" }] },
    outcomeKind: "call_tool_error",
    ...over,
  });
  const annotate = (matched: CanonicalMcpCall, lookup?: () => unknown) =>
    annotateSpansWithEvidence(
      [toolSpan()],
      mergeResult({ matchedByToolCallId: new Map([["toolu_1", matched]]) }),
      lookup,
    )[0];

  test("gains the cause and the argument check against the listed schema", () => {
    const lookups: unknown[] = [];
    const span = annotate(failed({}), (...args: unknown[]) => {
      lookups.push(args);
      return schema;
    });
    expect(span).toMatchObject({
      errorSource: "tool",
      errorType: "tool_error",
      invalidArguments: ["limit"],
    });
    expect(lookups).toEqual([["server-1", "search"]]);
  });

  test("keeps the cause and gets no check without a listed schema", () => {
    const span = annotate(failed({}), () => undefined);
    expect(span).toMatchObject({
      errorSource: "tool",
      errorType: "tool_error",
    });
    expect(span).not.toHaveProperty("invalidArguments");
  });

  test("a jsonrpc_error row and a success get no fields", () => {
    for (const outcomeKind of ["jsonrpc_error", "success"] as const) {
      const span = annotate(failed({ outcomeKind }), () => schema);
      expect(span).not.toHaveProperty("errorSource");
      expect(span).not.toHaveProperty("invalidArguments");
    }
  });
});

describe("the schema a call is checked against", () => {
  const limitTo = (maximum: number) => ({
    type: "object",
    properties: { limit: { type: "integer", maximum } },
  });
  // Two accounts of one server, each listing `search` with the given schema.
  const reads = vi.fn();
  const lookupFor = (work: unknown, personal: unknown) => {
    const listed: Record<string, unknown> = { work, personal };
    reads.mockClear();
    const manager = {
      getCapturedToolDeclarations: (key: string) => {
        reads(key);
        return { tools: [{ name: "search", inputSchema: listed[key] }] };
      },
    } as unknown as MCPClientManager;
    setManagerConnections(manager, {
      "server-1": [
        { key: "work", connectionId: "conn-work" },
        { key: "personal", connectionId: "conn-personal" },
      ],
    } as unknown as ConnectionsByServerId);
    return listedInputSchemaFrom(manager);
  };

  test("is the one every account of the server lists", () => {
    expect(lookupFor(limitTo(100), limitTo(100))("server-1", "search")).toEqual(
      limitTo(100),
    );
  });

  test("is none when the accounts list different schemas", () => {
    // The evidence row does not say which account the proxy called, so
    // checking against either would name the wrong paths for the other.
    expect(
      lookupFor(limitTo(100), limitTo(1000))("server-1", "search"),
    ).toBeUndefined();
  });

  test("reads each account's catalog once, however many calls fail", () => {
    const lookup = lookupFor(limitTo(100), limitTo(100));
    for (let i = 0; i < 20; i++) {
      expect(lookup("server-1", "search")).toEqual(limitTo(100));
    }
    expect(reads.mock.calls.map(([key]) => key)).toEqual(["work", "personal"]);
  });

  test("refuses a schema over the checker's cap without comparing it", () => {
    // A server can list a huge schema and fail many calls: 420 KiB x 20
    // errors once blocked the event loop for seconds.
    const huge = { ...limitTo(100), description: "x".repeat(430_000) };
    const lookup = lookupFor(huge, structuredClone(huge));
    vi.mocked(canonicalJson).mockClear();
    const started = performance.now();
    for (let i = 0; i < 20; i++) {
      expect(lookup("server-1", "search")).toBeUndefined();
    }
    expect(performance.now() - started).toBeLessThan(200);
    expect(canonicalJson).not.toHaveBeenCalled();
    expect(reads).toHaveBeenCalledTimes(2);
  });
});

describe("a wire-only call", () => {
  test("is marked reconstructed and carries its request id", () => {
    const [span] = annotateSpansWithEvidence(
      [toolSpan({ id: "span-2", toolCallId: "evidence:req-9" })],
      mergeResult({ wireOnlyCalls: [call("req-9")] }),
    );

    expect(span).toMatchObject({
      outputSource: "reconstructed",
      wireCorroborated: true,
      evidenceRequestId: "req-9",
    });
  });
});

describe("a narration-only call", () => {
  test("on a COMPLETE turn is stated as uncorroborated", () => {
    // The hallucination signal, and the only place it is a fact.
    const [span] = annotateSpansWithEvidence(
      [toolSpan()],
      mergeResult({ narrationOnlyToolCallIds: new Set(["toolu_1"]) }),
    );

    expect(span).toMatchObject({
      outputSource: "narration",
      wireCorroborated: false,
      evidenceStatus: "complete",
    });
  });

  test("on an INCOMPLETE turn says nothing about corroboration", () => {
    // "We could not look" is not "it did not happen". Stating false here
    // would turn a recording failure into an accusation against the model.
    const [span] = annotateSpansWithEvidence(
      [toolSpan()],
      mergeResult({
        completeness: { status: "incomplete", reason: "unsettled_row" },
        narrationOnlyToolCallIds: new Set(["toolu_1"]),
      }),
    );

    expect(span.outputSource).toBe("narration");
    expect(span).not.toHaveProperty("wireCorroborated");
    expect(span.evidenceStatus).toBe("incomplete");
  });
});

describe("spans that make no MCP claim", () => {
  test("a native harness tool gets the turn status and no corroboration verdict", () => {
    // Bash never crosses the proxy, so "was it corroborated?" has no answer.
    const [span] = annotateSpansWithEvidence(
      [
        toolSpan({
          toolCallId: "bash-1",
          toolName: "Bash",
          serverId: undefined,
        }),
      ],
      mergeResult(),
    );

    expect(span).not.toHaveProperty("wireCorroborated");
    expect(span).not.toHaveProperty("outputSource");
    expect(span.evidenceStatus).toBe("complete");
  });

  test("llm and step spans are left entirely alone", () => {
    // Stamping them would say something about a call they do not describe.
    const spans = annotateSpansWithEvidence(
      [
        { id: "s1", name: "LLM", category: "llm", startMs: 0, endMs: 1 },
        { id: "s2", name: "step", category: "step", startMs: 0, endMs: 1 },
      ] as EvalTraceSpan[],
      mergeResult(),
    );

    for (const span of spans) {
      expect(span).not.toHaveProperty("evidenceStatus");
      expect(span).not.toHaveProperty("outputSource");
    }
  });
});

describe("the input spans", () => {
  test("are not mutated", () => {
    // The accumulator holds these; editing in place would rewrite history that
    // has already been read.
    const original = toolSpan();
    annotateSpansWithEvidence(
      [original],
      mergeResult({
        matchedByToolCallId: new Map([["toolu_1", call("req-1")]]),
      }),
    );

    expect(original).not.toHaveProperty("evidenceRequestId");
  });
});
