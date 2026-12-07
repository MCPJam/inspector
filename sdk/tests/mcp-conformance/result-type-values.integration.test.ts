/**
 * S041 (`modern-result-type-known`) grades the `resultType` VALUE; check 23
 * (`modern-result-type-present`) grades only that the member is there.
 *
 * 2026-07-28 basic/index.mdx:83-84: "The set of supported `ResultType` values
 * **MUST** be created from the set defined in the core protocol and include
 * any additional values of supported extensions that are advertised via
 * capabilities", and "A `resultType` of any value unrecognized by the client
 * **MUST** be considered invalid." The core set is `complete` and
 * `input_required`; `task` comes from the tasks extension, so a server that
 * does not advertise it may not send it.
 *
 * A task result only shows up on a `tools/call`. In an explicit run the two
 * checks send the operator's `toolCalls` fixture once, with the tasks
 * extension declared, and also read the `tools/call` answers the run's other
 * checks got, here the output-schema check's call to the same fixture.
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

const ID: MCPCheckId = "modern-result-type-known";
const PRESENT: MCPCheckId = "modern-result-type-present";
const OUTPUT_SCHEMA: MCPCheckId = "modern-tool-output-schema-conformant";
const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

function byId(checks: MCPCheckResult[], id: MCPCheckId): MCPCheckResult {
  const found = checks.find((check) => check.id === id);
  if (!found) throw new Error(`check ${id} not found`);
  return found;
}

const verdict = (check: MCPCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

/**
 * Run against the dual-era fixture, rewriting answers on the way back.
 * `resultTypes` sets `result.resultType` per method (`omit` deletes it on
 * every result); `tasksExtension` advertises the tasks extension in
 * `server/discover`. With `fixture`, the run carries the operator's
 * `toolCalls` fixture; `withOutputSchema` also selects the output-schema
 * check, whose own call to the fixture declares nothing. `declared` records,
 * per `tools/call`, whether it declared the extension.
 */
async function run(options: {
  ids?: MCPCheckId[];
  resultTypes?: Record<string, unknown>;
  omit?: boolean;
  tasksExtension?: boolean;
  fixture?: boolean;
  withOutputSchema?: boolean;
  status?: number;
  protocolVersion?: string;
}): Promise<{
  check: MCPCheckResult;
  present: MCPCheckResult | undefined;
  declared: boolean[];
}> {
  const handler = createFixtureHandler();
  const declared: boolean[] = [];
  const ids = options.ids ?? [ID, PRESENT];
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: options.protocolVersion ?? "2026-07-28",
    checkIds: options.withOutputSchema ? [...ids, OUTPUT_SCHEMA] : ids,
    readinessIds: [],
    checkTimeout: 5_000,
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
      if (options.status) {
        return Response.json(
          { error: "unauthorized" },
          { status: options.status }
        );
      }
      if (method === "tools/call") {
        const sent = await request.clone().json();
        const extensions =
          sent.params?._meta?.["io.modelcontextprotocol/clientCapabilities"]
            ?.extensions ?? {};
        declared.push(TASKS_EXTENSION in extensions);
      }
      const response = await handler.fetch(request);
      const rewrite = method in (options.resultTypes ?? {});
      const advertise = options.tasksExtension && method === "server/discover";
      if (!rewrite && !advertise && !options.omit) return response;
      const answer = await response.json();
      if (!answer.result) {
        return Response.json(answer, { headers: response.headers });
      }
      if (options.omit) delete answer.result.resultType;
      if (rewrite) answer.result.resultType = options.resultTypes?.[method];
      if (advertise) {
        answer.result.capabilities.extensions = {
          ...answer.result.capabilities.extensions,
          [TASKS_EXTENSION]: {},
        };
      }
      return Response.json(answer, { headers: response.headers });
    },
  }).run();
  return {
    check: byId(result.checks, ID),
    present: result.checks.find((check) => check.id === PRESENT),
    declared,
  };
}

describe("S041 grades the resultType value (2026-07-28)", () => {
  it("P1: passes core values on discovery and the lists", async () => {
    const { check, present, declared } = await run({});
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(check.details?.resultTypes).toMatchObject({
      "server/discover": "complete",
      "tools/list": "complete",
    });
    expect(present?.status).toBe("passed");
    // A run with no fixture sends no tool call: background runs stay read-only.
    expect(declared).toEqual([]);
  });

  it("F1: fails a list result whose resultType is not a known value, and check 23 passes it", async () => {
    const { check, present } = await run({
      resultTypes: { "tools/list": "partial" },
    });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      'tools/list: "partial" is not a value the server supports'
    );
    // The member is there; only its value is wrong, and that is S041's rule.
    expect(present?.status).toBe("passed");
  });

  // S041 grades set membership only (basic/index.mdx:83): with the tasks
  // extension advertised, "task" is in the set wherever it shows up. Which
  // request may get it is another rule.
  it("passes task on a list when the tasks extension is advertised", async () => {
    const { check, present } = await run({
      tasksExtension: true,
      resultTypes: { "tools/list": "task" },
    });
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(present?.status).toBe("passed");
  });

  it("fails an unknown resultType on server/discover, and check 23 passes it", async () => {
    const { check, present } = await run({
      resultTypes: { "server/discover": "partial" },
    });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      'server/discover: "partial" is not a value the server supports'
    );
    expect(present?.status).toBe("passed");
  });

  // input_required is a core value, so it is in the set. That server/discover
  // must not send it is S147's rule (mrtr.mdx:192), not S041's.
  it("does not fail input_required on server/discover: it is a core value", async () => {
    const { check } = await run({
      resultTypes: { "server/discover": "input_required" },
    });
    expect(check.status).toBe("passed");
  });

  it("S1: is not applicable when no result carries a resultType, and check 23 fails that", async () => {
    const { check, present } = await run({ omit: true });
    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toContain(
      "No result the run got carries a resultType"
    );
    expect(present?.status).toBe("failed");
  });

  it("grades the values that are there when some results leave it out", async () => {
    const { check, present } = await run({
      resultTypes: { "tools/list": undefined, "prompts/list": "partial" },
    });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain('prompts/list: "partial"');
    expect(check.error?.message).not.toContain("tools/list");
    expect(present?.status).toBe("failed");
  });

  it("fails a resultType that is there but is not text, and check 23 passes it", async () => {
    const { check, present } = await run({ resultTypes: { "tools/list": 42 } });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      "tools/list: 42 is not a value the server supports"
    );
    expect(present?.status).toBe("passed");
  });

  it("fails when every result carries a value that is not text", async () => {
    const { check } = await run({
      resultTypes: {
        "server/discover": 42,
        "tools/list": 42,
        "prompts/list": 42,
        "resources/list": 42,
      },
    });
    expect(check.status).toBe("failed");
  });

  it("could not run, with check 23, when server/discover times out", async () => {
    const handler = createFixtureHandler();
    const result = await new MCPConformanceTest({
      serverUrl: "http://localhost/mcp",
      protocolVersion: "2026-07-28",
      checkIds: [ID, PRESENT],
      readinessIds: [],
      checkTimeout: 300,
      fetchFn: async (input, init) => {
        const request = new Request(input, init);
        if (request.headers.get("Mcp-Method") !== "server/discover") {
          return handler.fetch(request);
        }
        // Never answers: the request ends when the run's timer aborts it.
        return await new Promise<Response>((_, reject) => {
          const signal = init?.signal;
          signal?.addEventListener("abort", () => reject(signal.reason));
        });
      },
    }).run();
    for (const id of [ID, PRESENT]) {
      const check = byId(result.checks, id);
      expect(verdict(check), id).toBe("could-not-run");
      expect(check.error?.message, id).toContain("did not answer within");
    }
  });

  it("could not run, with check 23, when the server cannot be reached", async () => {
    const result = await new MCPConformanceTest({
      serverUrl: "http://localhost/mcp",
      protocolVersion: "2026-07-28",
      checkIds: [ID, PRESENT],
      readinessIds: [],
      checkTimeout: 2_000,
      // How Node's fetch reports a refused connection.
      fetchFn: async () => {
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), {
            code: "ECONNREFUSED",
          }),
        });
      },
    }).run();
    for (const id of [ID, PRESENT]) {
      const check = byId(result.checks, id);
      expect(verdict(check), id).toBe("could-not-run");
      expect(check.error?.message, id).toContain("could not be reached");
    }
  });

  it("does not read a TypeError of our own that mentions fetch as an unreachable server", async () => {
    const result = await new MCPConformanceTest({
      serverUrl: "http://localhost/mcp",
      protocolVersion: "2026-07-28",
      checkIds: [ID, PRESENT],
      readinessIds: [],
      checkTimeout: 2_000,
      // A bug in a fetch wrapper, not a refused connection.
      fetchFn: async () => {
        throw new TypeError("fetchFn is not a function");
      },
    }).run();
    for (const id of [ID, PRESENT]) {
      const check = byId(result.checks, id);
      expect(check.error?.message ?? "", id).not.toContain(
        "could not be reached"
      );
    }
  });

  it.each([
    ["partial", "failed", "could-not-run"],
    [undefined, "could-not-run", "failed"],
    ["complete", "could-not-run", "could-not-run"],
  ] as const)(
    "grades the results got before a later list cannot be reached (tools/list resultType %s)",
    async (toolsResultType, known, present) => {
      const handler = createFixtureHandler();
      const result = await new MCPConformanceTest({
        serverUrl: "http://localhost/mcp",
        protocolVersion: "2026-07-28",
        checkIds: [ID, PRESENT],
        readinessIds: [],
        checkTimeout: 2_000,
        fetchFn: async (input, init) => {
          const request = new Request(input, init);
          const method = request.headers.get("Mcp-Method");
          if (method === "prompts/list") throw new TypeError("fetch failed");
          const response = await handler.fetch(request);
          if (method !== "tools/list") return response;
          const body = await response.json();
          if (toolsResultType === undefined) delete body.result.resultType;
          else body.result.resultType = toolsResultType;
          return Response.json(body, { headers: response.headers });
        },
      }).run();
      expect(verdict(byId(result.checks, ID)), ID).toBe(known);
      expect(verdict(byId(result.checks, PRESENT)), PRESENT).toBe(present);
      if (known === "failed") {
        expect(byId(result.checks, ID).error?.message).toContain(
          'tools/list: "partial"'
        );
      }
    }
  );

  it("grades the one collection both checks share, not a second probe", async () => {
    const handler = createFixtureHandler();
    let toolsLists = 0;
    const result = await new MCPConformanceTest({
      serverUrl: "http://localhost/mcp",
      protocolVersion: "2026-07-28",
      // Check 23 runs first and hits the unreachable list.
      checkIds: [PRESENT, ID],
      readinessIds: [],
      checkTimeout: 2_000,
      fetchFn: async (input, init) => {
        const request = new Request(input, init);
        const method = request.headers.get("Mcp-Method");
        if (method === "prompts/list") throw new TypeError("fetch failed");
        const response = await handler.fetch(request);
        if (method !== "tools/list") return response;
        // "partial" the first time; a second probe would see "complete".
        const body = await response.json();
        body.result.resultType = ++toolsLists === 1 ? "partial" : "complete";
        return Response.json(body, { headers: response.headers });
      },
    }).run();
    expect(toolsLists).toBe(1);
    expect(verdict(byId(result.checks, PRESENT)), PRESENT).toBe(
      "could-not-run"
    );
    const known = byId(result.checks, ID);
    expect(verdict(known), ID).toBe("failed");
    expect(known.error?.message).toContain('tools/list: "partial"');
  });

  it("W1: could not run behind a login wall", async () => {
    const { check } = await run({ status: 401 });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.httpStatus).toBe(401);
  });

  it.each(["2025-11-25", "2025-06-18", "2025-03-26"])(
    "is not applicable on %s",
    async (protocolVersion) => {
      const { check } = await run({ protocolVersion });
      expect(verdict(check)).toBe("not-applicable");
    }
  );

  it("runs alone", async () => {
    const { check, present } = await run({
      ids: [ID],
      resultTypes: { "tools/list": "partial" },
    });
    expect(check.status).toBe("failed");
    expect(present).toBeUndefined();
  });
});

describe("S041 and tool results", () => {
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

  it("sends the fixture once when it runs alone", async () => {
    const { declared } = await run({ ids: [ID], fixture: true });
    expect(declared).toEqual([true]);
  });

  it("fails a task answer from a server that does not advertise the extension (caps=-tasks)", async () => {
    const { check, present, declared } = await run({
      fixture: true,
      resultTypes: { "tools/call": "task" },
    });
    expect(declared).toEqual([true]);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      'tools/call: "task", but the server does not advertise the tasks extension'
    );
    expect(present?.status).toBe("passed");
  });

  // A task to a request that did not declare the extension is S241's rule
  // (tasks.md:61, tasks-undeclared-creation-refused). The value is still in
  // the set when the server advertises the extension.
  it("passes a task answer to an undeclared tools/call when the extension is advertised", async () => {
    // The output-schema check calls the fixture without declaring it.
    const { check, declared } = await run({
      withOutputSchema: true,
      tasksExtension: true,
      resultTypes: { "tools/call": "task" },
    });
    expect(declared).toContain(false);
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
  });

  it("names the tool results it read when they are fine", async () => {
    const { check } = await run({ fixture: true });
    expect(check.status).toBe("passed");
    expect(check.details?.resultTypes).toMatchObject({
      "tools/call": "complete",
    });
  });

  it("leaves a tool result with no resultType to check 23", async () => {
    const { check, present } = await run({
      fixture: true,
      resultTypes: { "tools/call": "" },
    });
    expect(check.status).toBe("passed");
    expect(present?.status).toBe("failed");
    expect(present?.error?.message).toContain("tools/call");
  });

  it("grades a tool result's value even when no other result carries one", async () => {
    const { check } = await run({
      fixture: true,
      omit: true,
      resultTypes: { "tools/call": "partial" },
    });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain('tools/call: "partial"');
  });

  it("fails a tool resultType that is not a string, shown as JSON, and check 23 passes it", async () => {
    // `String()` on this object throws; the value is shown as JSON instead.
    const { check, present } = await run({
      fixture: true,
      resultTypes: { "tools/call": { toString: null } },
    });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      'tools/call: {"toString":null} is not a value the server supports'
    );
    expect(check.details?.resultTypes).toMatchObject({
      "tools/call": '{"toString":null}',
    });
    expect(present?.status).toBe("passed");
  });
});

/**
 * The server canvas runs only passive and read-only checks in the
 * background. Both checks call the operator's tool fixtures, so they are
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
    expect(backgroundSafe).not.toContain(PRESENT);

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
