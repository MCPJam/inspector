/**
 * A relayed harness turn records the same MCP span fields as the emulated
 * engine: the projection describes each settled call and hands the fields to
 * the turn by tool call id.
 */
import { jsonSchema } from "ai";
import { describe, expect, it, vi } from "vitest";
import { projectSelectedMcpServersAsHostTools } from "../host-executed-mcp-tools";
import { MrtrSuspendedSignal } from "../../mrtr-hosted-collector";

const inputSchema = jsonSchema({
  type: "object",
  properties: { limit: { type: "integer", maximum: 100 } },
});

function managerWith(execute: () => Promise<unknown>) {
  return {
    getServerConfig: vi.fn(() => ({ url: "x" })),
    getToolsForAiSdk: vi.fn(async () => ({
      list_records: { description: "d", inputSchema, execute },
    })),
  } as never as Parameters<
    typeof projectSelectedMcpServersAsHostTools
  >[0]["manager"];
}

async function callOnce(execute: () => Promise<unknown>) {
  const seen: Array<{ toolCallId: string; fields: unknown }> = [];
  const projected = await projectSelectedMcpServersAsHostTools({
    manager: managerWith(execute),
    selectedServerIds: ["records"],
    onCallFields: (entry) => seen.push(entry),
  });
  const tool = projected.tools["mcp__records__list_records"] as {
    execute: (input: unknown, options: unknown) => Promise<unknown>;
  };
  const outcome = await tool
    .execute({ limit: "500" }, { toolCallId: "call-1" })
    .then(
      (result) => ({ result }),
      (error: unknown) => ({ error }),
    );
  return { seen, outcome };
}

describe("projectSelectedMcpServersAsHostTools onCallFields", () => {
  it("describes a tool error result with its argument check", async () => {
    const failed = { isError: true, content: [{ type: "text", text: "no" }] };
    const { seen, outcome } = await callOnce(async () => failed);
    expect(outcome).toEqual({ result: failed });
    expect(seen).toEqual([
      {
        toolCallId: "call-1",
        fields: {
          errorType: "tool_error",
          errorSource: "tool",
          invalidArguments: ["limit"],
        },
      },
    ]);
  });

  it("describes a thrown failure and still throws it", async () => {
    const error = Object.assign(new Error("Too Many Requests"), { code: 429 });
    const { seen, outcome } = await callOnce(async () => {
      throw error;
    });
    expect(outcome).toEqual({ error });
    expect(seen).toEqual([
      {
        toolCallId: "call-1",
        fields: { errorType: "429", errorSource: "transport" },
      },
    ]);
  });

  it("records no failure for a call paused for the user's input, and still throws", async () => {
    const paused = new MrtrSuspendedSignal("cont-1", 1);
    const { seen, outcome } = await callOnce(async () => {
      throw paused;
    });
    expect(outcome).toEqual({ error: paused });
    expect(seen).toEqual([{ toolCallId: "call-1", fields: {} }]);
  });

  it("records no cause for a call that worked", async () => {
    const { seen } = await callOnce(async () => ({ content: [] }));
    expect(seen).toEqual([{ toolCallId: "call-1", fields: {} }]);
  });
});
