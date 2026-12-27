import { ConvexHttpClient } from "convex/browser";
import { describe, expect, test, vi } from "vitest";
import type { EvalTraceWidgetSnapshot } from "@/shared/eval-trace";
import {
  lockEvalSessionAfterUpdate,
  persistEvalTraceFanout,
} from "../persist-eval-trace.js";

type Fanout = Parameters<typeof persistEvalTraceFanout>[0];

function backend(answer: () => Promise<unknown>) {
  const client = new ConvexHttpClient("https://eval.test");
  return {
    client,
    action: vi.spyOn(client, "action").mockImplementation(answer),
  };
}

/** The turns one save sends, in order. */
async function turnsSent(over: Partial<Fanout> = {}) {
  const { client, action } = backend(async () => ({ skipped: false }));
  await persistEvalTraceFanout({
    convexClient: client,
    iterationId: "iter1",
    messages: [{ role: "user", content: "q" }],
    spans: undefined,
    prompts: undefined,
    ...over,
  });
  return action.mock.calls.map(([, sent]) => sent?.turn);
}

const spanOf = (promptIndex: number) => ({
  id: `s${promptIndex}`,
  name: "step",
  category: "step" as const,
  startMs: 0,
  endMs: 1,
  promptIndex,
});

test("a trace with no spans or prompts is saved as one first turn", async () => {
  const turns = await turnsSent();
  expect(turns.map((turn) => turn.promptIndex)).toEqual([0]);
});

test("a routing record for a prompt index with no turn rides on no other turn", async () => {
  const turns = await turnsSent({
    spans: [0, 1, 2].map(spanOf),
    harnessMcpByPromptIndex: new Map([
      [
        5,
        {
          version: 1,
          upstream: "mcpjam",
          delivery: "mcp-endpoint",
          profile: "client",
          gaps: [],
          reasons: ["orphan"],
          pinnedRuntimeVersion: "1.0.35",
          plannerVersion: "harness-mcp-plan-v1",
        },
      ],
    ]),
  });
  expect(turns).toHaveLength(3);
  expect(turns.filter((turn) => "harnessMcpAtTurn" in turn)).toEqual([]);
});

describe("lockEvalSessionAfterUpdate", () => {
  test("calls testSuites:lockEvalSession with the right iterationId + reason", async () => {
    const { client, action } = backend(async () => ({
      skipped: false,
      locked: true,
    }));

    await lockEvalSessionAfterUpdate({
      convexClient: client,
      iterationId: "iter-7",
      reason: "eval_failed",
    });

    expect(action.mock.calls).toEqual([
      [
        "testSuites:lockEvalSession",
        { iterationId: "iter-7", reason: "eval_failed" },
      ],
    ]);
  });

  test("swallows action errors so a missed lock doesn't fail a completed iteration", async () => {
    const { client } = backend(async () => {
      throw new Error("convex unreachable");
    });

    // Must not throw — the iteration is already finalized at the call
    // site and the auto-lock inside internalUpdateTestIteration is the
    // backstop (PR-2 review #4 defense-in-depth).
    await expect(
      lockEvalSessionAfterUpdate({
        convexClient: client,
        iterationId: "iter-7",
        reason: "eval_completed",
      }),
    ).resolves.toBeUndefined();
  });
});

describe("persistEvalTraceFanout — widget serialization", () => {
  const makeSnapshot = (
    overrides: Partial<EvalTraceWidgetSnapshot> = {},
  ): EvalTraceWidgetSnapshot => ({
    toolCallId: "call-1",
    toolName: "create_view",
    protocol: "mcp-apps",
    serverId: "excalidraw",
    toolMetadata: {},
    widgetHtmlBlobId: "storage-id-1",
    ...overrides,
  });

  const widgetsSent = async (...widgetSnapshots: EvalTraceWidgetSnapshot[]) =>
    (await turnsSent({ widgetSnapshots }))[0]!.widgets;

  test("widgets are attached to the LAST turn call only", async () => {
    const turns = await turnsSent({
      spans: [0, 1].map(spanOf),
      widgetSnapshots: [makeSnapshot()],
    });
    expect(turns.map((turn) => turn.widgets.length)).toEqual([0, 1]);
  });

  test("renames protocol → uiType and forwards friendly serverId verbatim", async () => {
    const [widget] = await widgetsSent(
      makeSnapshot({ protocol: "openai-apps", serverId: "my-server" }),
    );
    expect(widget.uiType).toBe("openai-apps");
    expect(widget.serverId).toBe("my-server");
    // protocol is the inspector field name; backend never sees it.
    expect(widget.protocol).toBeUndefined();
  });

  test("drops widgets without widgetHtmlBlobId; other widgets pass through", async () => {
    const widgets = await widgetsSent(
      makeSnapshot({ toolCallId: "good", widgetHtmlBlobId: "blob-good" }),
      makeSnapshot({ toolCallId: "missing-blob", widgetHtmlBlobId: undefined }),
    );
    expect(widgets).toHaveLength(1);
    expect(widgets[0].toolCallId).toBe("good");
  });

  test("sanitizes $-prefixed keys in widgetPermissions (Convex reserved-key protection)", async () => {
    // JSON Schema-shaped permissions — `$ref` / `$schema` would otherwise be
    // rejected by Convex's argument validator and collapse the entire
    // `appendEvalTurnTrace` call.
    const [widget] = await widgetsSent(
      makeSnapshot({
        widgetPermissions: {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          properties: { clipboard: { $ref: "#/definitions/Capability" } },
        },
      }),
    );
    expect(widget.widgetPermissions).toEqual({
      __convexReserved__schema: "https://json-schema.org/draft/2020-12/schema",
      properties: {
        clipboard: { __convexReserved__ref: "#/definitions/Capability" },
      },
    });
  });

  test("normalizes widgetCsp to backend shape, drops unknown keys", async () => {
    const [widget] = await widgetsSent(
      makeSnapshot({
        widgetCsp: {
          connectDomains: ["a.com", "b.com"],
          // Non-string entries filtered out.
          resourceDomains: ["good.com", 123, null],
          unrelatedField: "ignored",
        },
      }),
    );
    expect(widget.widgetCsp).toEqual({
      connectDomains: ["a.com", "b.com"],
      resourceDomains: ["good.com"],
    });
  });
});
