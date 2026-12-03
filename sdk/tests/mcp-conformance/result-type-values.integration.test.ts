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
import {
  PROTOCOL_CHECK_INTRUSIVENESS,
  isBackgroundSafeCheck,
} from "../../src/server-features/check-intrusiveness.js";
import { checkRef } from "../../src/server-features/check-map/index.js";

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
 * advertises the tasks extension in `server/discover`. With `fixture`, the
 * run carries the operator's `toolCalls` fixture, so check 23 sends it with
 * the tasks extension declared; `withOutputSchema` also selects the
 * output-schema check, whose own call to the fixture declares nothing.
 * `declared` records, per `tools/call`, whether it declared the extension.
 */
async function run(options: {
  resultTypes?: Record<string, unknown>;
  tasksExtension?: boolean;
  fixture?: boolean;
  withOutputSchema?: boolean;
}): Promise<{ check: MCPCheckResult; declared: boolean[] }> {
  const handler = createFixtureHandler();
  const declared: boolean[] = [];
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: "2026-07-28",
    checkIds: options.withOutputSchema ? [ID, OUTPUT_SCHEMA] : [ID],
    readinessIds: [],
    ...(options.fixture || options.withOutputSchema
      ? {
          fixtures: {
            toolCalls: [{ toolName: "echo", arguments: { message: "hi" } }],
          },
        }
      : {}),
    fetchFn: async (input, init) => {
      const request = new Request(input, init);
      const method = request.headers.get("Mcp-Method") ?? "";
      if (method === "tools/call") {
        const sent = await request.clone().json();
        const extensions =
          sent.params?._meta?.["io.modelcontextprotocol/clientCapabilities"]
            ?.extensions ?? {};
        declared.push(TASKS_EXTENSION in extensions);
      }
      const response = await handler.fetch(request);
      const resultType = options.resultTypes?.[method];
      const advertise =
        options.tasksExtension && method === "server/discover";
      if (!(method in (options.resultTypes ?? {})) && !advertise) {
        return response;
      }
      const answer = await response.json();
      if (method in (options.resultTypes ?? {})) {
        answer.result.resultType = resultType;
      }
      if (advertise) {
        answer.result.capabilities.extensions = {
          ...answer.result.capabilities.extensions,
          [TASKS_EXTENSION]: {},
        };
      }
      return Response.json(answer, { headers: response.headers });
    },
  }).run();
  return { check: byId(result.checks, ID), declared };
}

describe("check 23 grades the resultType value", () => {
  it("passes core values on discovery and the lists", async () => {
    const { check, declared } = await run({});
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    // A run with no fixture sends no tool call: background runs stay read-only.
    expect(declared).toEqual([]);
  });

  it("fails a list result whose resultType is not a known value (23.F2)", async () => {
    const { check } = await run({ resultTypes: { "tools/list": "partial" } });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain('tools/list: "partial"');
  });

  it("fails task on a list even when the tasks extension is advertised", async () => {
    const { check } = await run({
      tasksExtension: true,
      resultTypes: { "tools/list": "task" },
    });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("only a tools/call may return");
  });
});

describe("check 23 and tool results", () => {
  it("sends the fixture with the tasks extension declared, and passes a task when the server advertises it (23.P3)", async () => {
    const { check, declared } = await run({
      fixture: true,
      tasksExtension: true,
      resultTypes: { "tools/call": "task" },
    });
    expect(declared).toEqual([true]);
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(check.details?.resultTypes).toMatchObject({ "tools/call": "task" });
  });

  it("fails a task answer from a server that does not advertise the extension (23.F2, caps=-tasks)", async () => {
    const { check, declared } = await run({
      fixture: true,
      resultTypes: { "tools/call": "task" },
    });
    expect(declared).toEqual([true]);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      'tools/call: "task", but the server does not advertise the tasks extension'
    );
  });

  it("fails a task answer to a tools/call that did not declare the extension, even when advertised", async () => {
    // The output-schema check calls the fixture without declaring it.
    const { check, declared } = await run({
      withOutputSchema: true,
      tasksExtension: true,
      resultTypes: { "tools/call": "task" },
    });
    expect(declared).toContain(false);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      "but the request did not declare the tasks extension"
    );
  });

  it("names the tool results it read when they are fine", async () => {
    const { check } = await run({ fixture: true });
    expect(check.status).toBe("passed");
    expect(check.details?.resultTypes).toMatchObject({
      "tools/call": "complete",
    });
  });

  it("fails a tool result with no resultType", async () => {
    const { check } = await run({
      fixture: true,
      resultTypes: { "tools/call": "" },
    });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("tools/call");
  });

  it("fails a resultType that is not a string, and still returns the report", async () => {
    // `String()` on this object throws; the value is shown as JSON instead.
    const { check } = await run({
      fixture: true,
      resultTypes: { "tools/call": { toString: null } },
    });
    expect(check.status).toBe("failed");
    expect(check.details?.resultTypes).toMatchObject({
      "tools/call": '{"toString":null}',
    });
  });
});

/**
 * The server canvas runs only passive and read-only checks in the
 * background. Check 23 calls the operator's tool fixtures, so it is
 * side-effecting, and a background selection must send no tool call even
 * when fixtures are configured.
 */
describe("a background-safe selection with tool fixtures", () => {
  it("sends no tools/call", async () => {
    const handler = createFixtureHandler();
    const methods: string[] = [];
    const backgroundSafe = (
      Object.keys(PROTOCOL_CHECK_INTRUSIVENESS) as MCPCheckId[]
    ).filter((id) => isBackgroundSafeCheck(checkRef("protocol", id)));
    expect(backgroundSafe).not.toContain(ID);

    await new MCPConformanceTest({
      serverUrl: "http://localhost/mcp",
      protocolVersion: "2026-07-28",
      checkIds: backgroundSafe,
      readinessIds: [],
      fixtures: {
        toolCalls: [{ toolName: "echo", arguments: { message: "hi" } }],
      },
      fetchFn: async (input, init) => {
        const request = new Request(input, init);
        methods.push(request.headers.get("Mcp-Method") ?? request.method);
        return handler.fetch(request);
      },
    }).run();

    expect(methods.length).toBeGreaterThan(0);
    expect(methods).not.toContain("tools/call");
  });
});
