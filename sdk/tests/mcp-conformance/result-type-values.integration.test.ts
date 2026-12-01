/**
 * Check 23 (`modern-result-type-present`) grades the `resultType` VALUE, not
 * only its presence (catalog 23.F2, new bug 32).
 *
 * 2026-07-28 basic/index.mdx:83-84: "The set of supported `ResultType` values
 * **MUST** be created from the set defined in the core protocol and include
 * any additional values of supported extensions that are advertised via
 * capabilities", and "A `resultType` of any value unrecognized by the client
 * **MUST** be considered invalid." The core set is `complete` and
 * `input_required`; `task` comes from the tasks extension, so a server that
 * does not advertise it may not send it.
 *
 * A task result only shows up on a `tools/call`, and check 23 sends no tool
 * call of its own (it stays read-only). It reads the `tools/call` answers the
 * run's other checks got, here the output-schema check's `toolCalls` fixture.
 */

import { describe, expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";
import { createFixtureHandler } from "../support/dual-era-fixture.js";

const ID: MCPCheckId = "modern-result-type-present";
const OUTPUT_SCHEMA: MCPCheckId = "modern-tool-output-schema-conformant";
const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

function byId(checks: MCPCheckResult[], id: MCPCheckId): MCPCheckResult {
  const found = checks.find((check) => check.id === id);
  if (!found) throw new Error(`check ${id} not found`);
  return found;
}

/**
 * Run against the dual-era fixture, rewriting answers on the way back.
 * `resultTypes` sets `result.resultType` per method; `tasksExtension`
 * advertises the tasks extension in `server/discover`.
 */
async function run(options: {
  resultTypes?: Record<string, string>;
  tasksExtension?: boolean;
  callTool?: boolean;
}): Promise<MCPCheckResult> {
  const handler = createFixtureHandler();
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: "2026-07-28",
    checkIds: options.callTool ? [ID, OUTPUT_SCHEMA] : [ID],
    readinessIds: [],
    ...(options.callTool
      ? {
          fixtures: {
            toolCalls: [{ toolName: "echo", arguments: { message: "hi" } }],
          },
        }
      : {}),
    fetchFn: async (input, init) => {
      const request = new Request(input, init);
      const method = request.headers.get("Mcp-Method") ?? "";
      const response = await handler.fetch(request);
      const resultType = options.resultTypes?.[method];
      const advertise =
        options.tasksExtension && method === "server/discover";
      if (resultType === undefined && !advertise) return response;
      const body = await response.json();
      if (resultType !== undefined) body.result.resultType = resultType;
      if (advertise) {
        body.result.capabilities.extensions = {
          ...body.result.capabilities.extensions,
          [TASKS_EXTENSION]: {},
        };
      }
      return Response.json(body, { headers: response.headers });
    },
  }).run();
  return byId(result.checks, ID);
}

describe("check 23 grades the resultType value", () => {
  it("passes core values on discovery and the lists", async () => {
    const check = await run({});
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
  });

  it("fails a list result whose resultType is not a known value (23.F2)", async () => {
    const check = await run({ resultTypes: { "tools/list": "partial" } });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain('tools/list: "partial"');
  });

  it("fails a tool result of type task when the tasks extension is not advertised (23.F2)", async () => {
    const check = await run({
      callTool: true,
      resultTypes: { "tools/call": "task" },
    });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain('tools/call: "task"');
    expect(check.error?.message).toContain("tasks extension");
  });

  it("passes a tool result of type task when the tasks extension is advertised (23.P3)", async () => {
    const check = await run({
      callTool: true,
      tasksExtension: true,
      resultTypes: { "tools/call": "task" },
    });
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(check.details?.resultTypes).toMatchObject({ "tools/call": "task" });
  });

  it("names the tool results it read when they are fine", async () => {
    const check = await run({ callTool: true });
    expect(check.status).toBe("passed");
    expect(check.details?.resultTypes).toMatchObject({
      "tools/call": "complete",
    });
  });

  it("fails a tool result with no resultType", async () => {
    const check = await run({
      callTool: true,
      resultTypes: { "tools/call": "" },
    });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("tools/call");
  });
});
