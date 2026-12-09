/**
 * `tasks-partial-update-keeps-unanswered` (S269), run end to end against the
 * extension fixture over a real socket. One test per rubric row, plus the
 * setup gaps and the `conformance-new-checks` gate.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { MCPTasksConformanceTest } from "../../src/tasks-conformance/index.js";
import type {
  MCPTasksCheckId,
  MCPTasksCheckResult,
} from "../../src/tasks-conformance/index.js";
import {
  EXTENSION_PROTOCOL_VERSION,
  PARTIAL_INPUT_REQUESTS,
  SYNC_TOOL_NAME,
  TASK_TOOL_NAME,
  defaultTaskPhases,
  serveExtensionTasksFixture,
  taskTool,
  type ExtensionTasksFixtureOptions,
  type ServedExtensionTasksFixture,
  type TaskPhase,
} from "../support/extension-tasks-fixture.js";

const ID = "tasks-partial-update-keeps-unanswered" as MCPTasksCheckId;
const NAME = { name: { action: "accept", content: { name: "Ada" } } };
const CITY = { city: { action: "accept", content: { city: "Lima" } } };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close().catch(() => {});
});

const WORKING: TaskPhase = {
  status: "working",
  ttlMs: 60_000,
  pollIntervalMs: 5,
};
const DONE: TaskPhase = {
  status: "completed",
  result: { content: [{ type: "text", text: "done" }], isError: false },
};
/** Asks for `name` and `city`, then shows `after` once `name` is answered. */
function asksTwo(...after: TaskPhase[]): TaskPhase[] {
  return [
    WORKING,
    {
      status: "input_required",
      inputRequests: PARTIAL_INPUT_REQUESTS,
      awaitInputKeys: after.length > 0 ? ["name"] : ["name", "city"],
    },
    ...(after.length > 0 ? after : [DONE]),
  ];
}

async function serve(
  phases: TaskPhase[],
  options: ExtensionTasksFixtureOptions = {}
): Promise<ServedExtensionTasksFixture> {
  const fixture = await serveExtensionTasksFixture({
    tools: { [TASK_TOOL_NAME]: taskTool(phases) },
    ...options,
  });
  closers.push(fixture.close);
  return fixture;
}

async function grade(
  url: string,
  overrides: Record<string, unknown> = {}
): Promise<MCPTasksCheckResult> {
  const result = await new MCPTasksConformanceTest({
    url,
    mcpProtocolVersion: EXTENSION_PROTOCOL_VERSION,
    timeout: 10_000,
    toolName: TASK_TOOL_NAME,
    pollTimeoutMs: 3_000,
    checkIds: [ID],
    inputResponses: NAME,
    __newChecks: true,
    ...overrides,
  } as never).run();
  const found = result.checks.find((entry) => entry.id === ID);
  if (!found) throw new Error("the check produced no result");
  return found;
}

const updates = (fixture: ServedExtensionTasksFixture) =>
  fixture.received
    .filter((request) => request.method === "tasks/update")
    .map((request) => Object.keys(request.params?.inputResponses as object));

describe("tasks-partial-update-keeps-unanswered", () => {
  it("P1: passes when the task still waits and lists the unanswered key", async () => {
    const fixture = await serve(asksTwo());
    const entry = await grade(fixture.url);
    expect([entry.status, entry.error?.message]).toEqual(["passed", undefined]);
    expect(entry.details).toMatchObject({
      requested: ["name", "city"],
      answered: ["name"],
      unanswered: ["city"],
      listed: ["city"],
    });
    // One update, with the one configured answer: a strict subset.
    expect(updates(fixture)).toEqual([["name"]]);
  });

  it("F1: fails when the task still waits but inputRequests is empty", async () => {
    const fixture = await serve(
      asksTwo({ status: "input_required", inputRequests: {} })
    );
    const entry = await grade(fixture.url);
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain(
      'the task still reports input_required but its inputRequests is empty: "city" got no answer and is missing'
    );
    expect(entry.details).toMatchObject({ missing: ["city"], listed: [] });
  });

  it("skips when the unanswered key is replaced by a new request", async () => {
    // tasks.md, Task Update Requests: a request that "has been superseded" is
    // not outstanding, so the frame does not show a request left out.
    const fixture = await serve(
      asksTwo({
        status: "input_required",
        inputRequests: { confirm: PARTIAL_INPUT_REQUESTS.city },
      })
    );
    const entry = await grade(fixture.url);
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "not-applicable",
    ]);
    expect(entry.error?.message).toContain(
      'the task asks for "confirm" and no longer lists "city"'
    );
    expect(entry.details).toMatchObject({
      missing: ["city"],
      added: ["confirm"],
    });
  });

  it("passes when the answered key is still listed beside the unanswered one", async () => {
    // The acknowledgement is eventually consistent: a read may still show the
    // request that was just answered.
    const fixture = await serve(
      asksTwo({
        status: "input_required",
        inputRequests: {
          again: PARTIAL_INPUT_REQUESTS.name,
          city: PARTIAL_INPUT_REQUESTS.city,
        },
      })
    );
    expect((await grade(fixture.url)).status).toBe("passed");
  });

  it("S1: skips a task that asks for one input only", async () => {
    const entry = await grade((await serve(defaultTaskPhases())).url);
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "not-applicable",
    ]);
    expect(entry.error?.message).toContain("asked for one input only");
  });

  it("S1: skips a task that never asks for input", async () => {
    const entry = await grade((await serve([WORKING, DONE])).url);
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "not-applicable",
    ]);
    expect(entry.error?.message).toContain("never reported input_required");
  });

  it("S1: skips when the server refuses the partial update with an error", async () => {
    const fixture = await serve(asksTwo(), {
      rejectUpdateWithInvalidParams: true,
    });
    const entry = await grade(fixture.url);
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "not-applicable",
    ]);
    expect(entry.error?.message).toContain(
      "The server refused the partial tasks/update (-32602"
    );
  });

  it("skips when the task stops waiting after the partial answer", async () => {
    const entry = await grade((await serve(asksTwo(DONE))).url);
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "not-applicable",
    ]);
    expect(entry.error?.message).toContain('the task went to "completed"');
  });

  it("skips, and sends no update, when no answers are configured", async () => {
    const fixture = await serve(asksTwo());
    const entry = await grade(fixture.url, { inputResponses: undefined });
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "not-applicable",
    ]);
    expect(entry.error?.message).toContain("no inputResponses were configured");
    expect(updates(fixture)).toEqual([]);
  });

  it("reports answers that cover every request as setup to fix", async () => {
    const fixture = await serve(asksTwo());
    const entry = await grade(fixture.url, {
      inputResponses: { ...NAME, ...CITY },
    });
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(entry.details).toMatchObject({ missingInput: "tasksProbe" });
    expect(entry.error?.message).toContain("Remove the answer to one request");
  });

  it("reports answers that match no requested key as setup to fix", async () => {
    const fixture = await serve(asksTwo());
    const entry = await grade(fixture.url, {
      inputResponses: { other: NAME.name },
    });
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(entry.details).toMatchObject({ missingInput: "tasksProbe" });
  });

  it("reports a tool that makes no task as setup to fix", async () => {
    const fixture = await serveExtensionTasksFixture();
    closers.push(fixture.close);
    const entry = await grade(fixture.url, { toolName: SYNC_TOOL_NAME });
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(entry.details).toMatchObject({ missingInput: "tasksProbe" });
  });

  it("skips a server that does not declare the tasks extension", async () => {
    const fixture = await serve(asksTwo(), { advertiseTasksExtension: false });
    const entry = await grade(fixture.url);
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "not-applicable",
    ]);
  });

  async function loginWall(): Promise<string> {
    const server = http.createServer((_req, res) => {
      res.writeHead(401, { "www-authenticate": 'Bearer realm="test"' }).end();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve)
    );
    closers.push(
      () => new Promise<void>((resolve) => server.close(() => resolve()))
    );
    const { port } = server.address() as AddressInfo;
    return `http://127.0.0.1:${port}/mcp`;
  }

  it("W1: a 401 is a login to fix, so the check could not run", async () => {
    const entry = await grade(await loginWall());
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(entry.details).toMatchObject({ missingInput: "login" });
  });

  it("is not applicable behind a login wall when the run is pinned to a 2025 version", async () => {
    for (const version of ["2025-03-26", "2025-06-18", "2025-11-25"]) {
      const result = await new MCPTasksConformanceTest({
        url: await loginWall(),
        mcpProtocolVersion: version,
        timeout: 5_000,
        toolName: TASK_TOOL_NAME,
        checkIds: [ID, "tasks-ttl-shape"],
        __newChecks: true,
      } as never).run();
      // The older checks keep the suite's login verdict.
      expect(
        Object.fromEntries(
          result.checks.map((entry) => [
            entry.id,
            [entry.status, entry.skipReason],
          ])
        ),
        version
      ).toEqual({
        [ID]: ["skipped", "not-applicable"],
        "tasks-ttl-shape": ["skipped", "could-not-run"],
      });
      expect(
        result.checks.find((entry) => entry.id === ID)?.error?.message
      ).toBe("check applies to the extension wire only");
    }
  });

  it("is not a skip when a pinned 2025 run cannot connect at all", async () => {
    // Only a refusal of credentials says the server is there; a refused
    // connection keeps the suite's own verdict.
    const server = http.createServer();
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve)
    );
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const result = await new MCPTasksConformanceTest({
      url: `http://127.0.0.1:${port}/mcp`,
      mcpProtocolVersion: "2025-11-25",
      timeout: 5_000,
      toolName: TASK_TOOL_NAME,
      checkIds: [ID],
      __newChecks: true,
    } as never).run();
    expect(result.checks.map((entry) => entry.status)).toEqual(["failed"]);
  });
});

describe("tasks-partial-update-keeps-unanswered behind conformance-new-checks", () => {
  it("is left out of a default run and refused by id without the flag", async () => {
    const fixture = await serve(asksTwo());
    const config = {
      url: fixture.url,
      mcpProtocolVersion: EXTENSION_PROTOCOL_VERSION,
      timeout: 10_000,
      toolName: TASK_TOOL_NAME,
      pollTimeoutMs: 2_000,
    };
    const byDefault = await new MCPTasksConformanceTest(config as never).run();
    expect(byDefault.checks.map((entry) => entry.id)).not.toContain(ID);
    expect(
      () => new MCPTasksConformanceTest({ ...config, checkIds: [ID] } as never)
    ).toThrow(`Unknown MCP Tasks conformance check id: ${ID}`);
  });
});
