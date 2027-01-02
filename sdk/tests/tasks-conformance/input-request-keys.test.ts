/**
 * The input request key checks. Each rubric row runs end to end against the
 * extension fixture over a real socket; the record the checks read is also
 * tested on its own.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { MCPTasksConformanceTest } from "../../src/tasks-conformance/index.js";
import type {
  MCPTasksCheckId,
  MCPTasksCheckResult,
} from "../../src/tasks-conformance/index.js";
import type { TaskCheckContext } from "../../src/tasks-conformance/check-context.js";
import { TaskGroupRunner } from "../../src/tasks-conformance/group-runner.js";
import { normalizeMCPTasksConformanceConfig } from "../../src/tasks-conformance/validation.js";
import {
  findInputKeyProblems,
  readInputKeyTimeline,
  runInputRequestKeyChecks,
  type InputKeyEvent,
} from "../../src/tasks-conformance/input-request-keys.js";
import {
  DEFAULT_INPUT_REQUESTS,
  EXTENSION_PROTOCOL_VERSION,
  SYNC_TOOL_NAME,
  TASK_TOOL_NAME,
  defaultTaskPhases,
  serveExtensionTasksFixture,
  taskTool,
  type ExtensionTasksFixtureOptions,
  type TaskPhase,
} from "../support/extension-tasks-fixture.js";

const ONE_REQUEST: MCPTasksCheckId = "tasks-input-request-key-one-request";
const NOT_REUSED: MCPTasksCheckId = "tasks-input-request-key-not-reused";
/** Every input key check: the rows they share run once for each. */
const UNIQUE: MCPTasksCheckId = "tasks-input-request-keys-unique";
const INPUT_KEY_CHECKS = [ONE_REQUEST, NOT_REUSED, UNIQUE];

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close().catch(() => {});
});

const FIRST = DEFAULT_INPUT_REQUESTS;
/** Another request under the same key `name`. */
const OTHER = {
  name: {
    method: "elicitation/create",
    params: {
      mode: "form",
      message: "What should we call you?",
      requestedSchema: {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"],
      },
    },
  },
};
const ANSWER = { name: { action: "accept", content: { name: "Ada" } } };
const DONE: TaskPhase = {
  status: "completed",
  result: { content: [{ type: "text", text: "done" }], isError: false },
};
const WORKING: TaskPhase = {
  status: "working",
  ttlMs: 60_000,
  pollIntervalMs: 5,
};
/** Waits for an answer to `name`, showing `requests` on every read. */
const waits = (requests: Record<string, unknown> = FIRST): TaskPhase => ({
  status: "input_required",
  inputRequests: requests,
  awaitInputKeys: ["name"],
  pollIntervalMs: 5,
});

/** Shows the first request on one read, then another one under the same key. */
const swapsRequest = (): TaskPhase[] => [
  WORKING,
  { status: "input_required", inputRequests: FIRST, pollIntervalMs: 5 },
  waits(OTHER),
  DONE,
];
/**
 * After the answer the task works, then waits again with a request under the
 * answered key. `extra` puts it on the wire: the fixture drops answered keys.
 */
const reusesKey = (again: Record<string, unknown>): TaskPhase[] => [
  waits(),
  WORKING,
  {
    status: "input_required",
    pollIntervalMs: 5,
    polls: 1_000,
    extra: { inputRequests: again },
  },
  DONE,
];
const neverAsks = (): TaskPhase[] => [WORKING, DONE];
/** The first request, with a `traceparent` in `params._meta` that names one span. */
const stamped = (span: string) => {
  const name = FIRST.name as {
    method: string;
    params: Record<string, unknown>;
  };
  return {
    name: {
      ...name,
      params: {
        ...name.params,
        _meta: {
          traceparent: `00-0af7651916cd43dd8448eb211c80319c-${span}-01`,
        },
      },
    },
  };
};
/** A `roots/list` under `name`: its `params` are optional, so it has none. */
const ROOTS = { name: { method: "roots/list" } };
/** The same `roots/list`, with only a `traceparent` in `params._meta`. */
const TRACED_ROOTS = {
  name: {
    ...ROOTS.name,
    params: {
      _meta: {
        traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
      },
    },
  },
};
/** A second question, under its own key. */
const CONFIRM = {
  method: "elicitation/create",
  params: {
    mode: "form",
    message: "Shall we go on?",
    requestedSchema: {
      type: "object",
      properties: { ok: { type: "boolean" } },
      required: ["ok"],
    },
  },
};

async function run(
  phases: TaskPhase[],
  checkIds: MCPTasksCheckId[],
  overrides: Record<string, unknown> = {},
  options: ExtensionTasksFixtureOptions = {}
): Promise<Map<MCPTasksCheckId, MCPTasksCheckResult>> {
  const fixture = await serveExtensionTasksFixture({
    ...options,
    tools: {
      [TASK_TOOL_NAME]: taskTool(phases),
      [SYNC_TOOL_NAME]: { mode: "sync", result: { content: [] } },
    },
  });
  closers.push(fixture.close);
  const { failReadsFrom, rejectUpdate, ...config } = overrides as {
    failReadsFrom?: number;
    rejectUpdate?: number;
  };
  const result = await new MCPTasksConformanceTest({
    url:
      failReadsFrom === undefined && rejectUpdate === undefined
        ? fixture.url
        : await refusing(fixture.url, failReadsFrom, rejectUpdate),
    mcpProtocolVersion: EXTENSION_PROTOCOL_VERSION,
    timeout: 10_000,
    toolName: TASK_TOOL_NAME,
    pollTimeoutMs: 1_500,
    checkIds,
    ...config,
  } as never).run();
  return new Map(result.checks.map((entry) => [entry.id, entry]));
}

/** A server that answers every request with 401. */
async function loginWall(): Promise<string> {
  const server = http.createServer((_req, res) => {
    res.writeHead(401, { "www-authenticate": 'Bearer realm="test"' }).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise((resolve) => server.close(() => resolve())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
}

/**
 * Stands in front of a fixture and answers every `tasks/get` from the
 * `failFrom`-th on, and the `rejectUpdate`-th `tasks/update`, with a JSON-RPC
 * error. Everything else passes through.
 */
async function refusing(
  target: string,
  failFrom = Infinity,
  rejectUpdate = 0
): Promise<string> {
  let reads = 0;
  let updates = 0;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    let message: { id?: unknown; method?: unknown } = {};
    try {
      message = JSON.parse(body.toString("utf8"));
    } catch {
      // Not JSON: pass it through.
    }
    const error =
      message.method === "tasks/get" && (reads += 1) >= failFrom
        ? { code: -32603, message: "task store offline" }
        : message.method === "tasks/update" && (updates += 1) === rejectUpdate
          ? { code: -32602, message: "inputResponses rejected" }
          : undefined;
    if (error) {
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, error }));
      return;
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (
        typeof value === "string" &&
        name !== "host" &&
        name !== "content-length"
      ) {
        headers.set(name, value);
      }
    }
    const answer = await fetch(target, {
      method: req.method,
      headers,
      ...(body.length > 0 ? { body } : {}),
    });
    const passed: Record<string, string> = {};
    answer.headers.forEach((value, name) => {
      if (
        name !== "content-length" &&
        name !== "content-encoding" &&
        name !== "transfer-encoding"
      ) {
        passed[name] = value;
      }
    });
    res
      .writeHead(answer.status, passed)
      .end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise((resolve) => server.close(() => resolve())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}${new URL(target).pathname}`;
}

const grade = (entry: MCPTasksCheckResult | undefined) =>
  entry?.status === "skipped" ? entry.skipReason : entry?.status;

describe("the record the input key checks read", () => {
  const read = (
    requests: Record<string, unknown> = {},
    status = "input_required"
  ): InputKeyEvent => ({
    kind: "read",
    status,
    requests,
  });
  const answered: InputKeyEvent = { kind: "answered", keys: ["name"] };

  it("keeps the tasks/get answers and acknowledged answers of one task, in order", () => {
    const sent = [
      { id: 1, method: "tools/call", params: { name: "t" } },
      { id: 2, method: "tasks/get", params: { taskId: "a" } },
      { id: 3, method: "tasks/get", params: { taskId: "other" } },
      {
        id: 4,
        method: "tasks/update",
        params: { taskId: "a", inputResponses: ANSWER },
      },
      {
        id: 5,
        method: "tasks/update",
        params: { taskId: "a", inputResponses: ANSWER },
      },
      { id: 6, method: "tasks/get", params: { taskId: "a" } },
    ];
    const received = [
      {
        id: 1,
        result: { resultType: "task", taskId: "a", status: "input_required" },
      },
      {
        id: 2,
        result: { taskId: "a", status: "input_required", inputRequests: FIRST },
      },
      {
        id: 3,
        result: {
          taskId: "other",
          status: "input_required",
          inputRequests: OTHER,
        },
      },
      { id: 4, result: { resultType: "complete" } },
      { id: 5, error: { code: -32602, message: "no" } },
      { id: 6, result: { taskId: "a", status: "completed" } },
    ];
    expect(readInputKeyTimeline(sent, received, "a")).toEqual([
      read(FIRST),
      answered,
      read({}, "completed"),
    ]);
  });

  it("finds nothing wrong when the key is answered once and never comes back", () => {
    const findings = findInputKeyProblems([
      read(FIRST),
      read(FIRST),
      answered,
      // tasks/update is eventually consistent: the old request may still show.
      read(FIRST),
      read({}, "working"),
      read({}, "completed"),
    ]);
    expect(findings).toMatchObject({
      reads: 5,
      keys: ["name"],
      comparedKeys: ["name"],
      deliveredKeys: ["name"],
      ended: true,
    });
    expect(findings.swapped).toBeUndefined();
    expect(findings.reused).toBeUndefined();
  });

  it("reads the same request with its members in another order as the same request", () => {
    const reordered = {
      name: Object.fromEntries(Object.entries(FIRST.name as object).reverse()),
    };
    expect(
      findInputKeyProblems([read(FIRST), read(reordered)]).swapped
    ).toBeUndefined();
  });

  it("reads a request whose only change is params._meta as the same request, before and after its answer", () => {
    const findings = findInputKeyProblems([
      read(stamped("00f067aa0ba902b7")),
      read(stamped("b7ad6b7169203331")),
      answered,
      read(stamped("53995c3f42cd8ad8")),
    ]);
    expect(findings.swapped).toBeUndefined();
    expect(findings.reused).toBeUndefined();
    // Any other change in params is still another request.
    const asked = (message: string) => ({
      name: { ...(FIRST.name as object), params: { message } },
    });
    expect(
      findInputKeyProblems([read(asked("a")), read(asked("b"))]).swapped
    ).toMatchObject({ key: "name" });
  });

  it("reads a roots/list with no params, with {} and with only params._meta as one request", () => {
    const findings = findInputKeyProblems([
      read(ROOTS),
      answered,
      read(TRACED_ROOTS),
      read({ name: { ...ROOTS.name, params: {} } }),
    ]);
    expect(findings.swapped).toBeUndefined();
    expect(findings.reused).toBeUndefined();
  });

  it("names the keys the last read waits on that no answer went to", () => {
    const waiting = findInputKeyProblems([
      read(FIRST),
      answered,
      read({ ...FIRST, confirm: CONFIRM }),
    ]);
    expect(waiting.unansweredKeys).toEqual(["confirm"]);
    expect(
      findInputKeyProblems([read(FIRST), answered, read({}, "completed")])
        .unansweredKeys
    ).toEqual([]);
  });

  it("finds a key that holds another request before any answer", () => {
    const findings = findInputKeyProblems([read(FIRST), read(OTHER)]);
    expect(findings.swapped).toMatchObject({ key: "name", afterAnswer: false });
    expect(findings.reused).toBeUndefined();
  });

  it("finds a key that comes back with the same request after it was gone", () => {
    const findings = findInputKeyProblems([
      read(FIRST),
      answered,
      read({}, "working"),
      read(FIRST),
    ]);
    expect(findings.reused).toMatchObject({ key: "name", how: "came-back" });
    expect(findings.swapped).toBeUndefined();
  });

  it("finds a key that holds another request right after its answer", () => {
    const findings = findInputKeyProblems([read(FIRST), answered, read(OTHER)]);
    expect(findings.swapped).toMatchObject({ key: "name", afterAnswer: true });
    expect(findings.reused).toMatchObject({ key: "name", how: "new-request" });
  });

  it("does not call the same request shown again after a read without it a second request", () => {
    const findings = findInputKeyProblems([
      read(FIRST),
      read({}, "working"),
      read(FIRST),
    ]);
    expect(findings.swapped).toBeUndefined();
    // No answer was delivered for it, so it is not a reused key either.
    expect(findings.reused).toBeUndefined();
  });
});

describe("tasks-input-request-key-one-request", () => {
  it("P1: passes when key `name` holds the same request on every read", async () => {
    const entry = (await run(defaultTaskPhases(), [ONE_REQUEST])).get(
      ONE_REQUEST
    );
    expect([grade(entry), entry?.error?.message]).toEqual([
      "passed",
      undefined,
    ]);
    expect(entry?.details).toMatchObject({
      keys: ["name"],
      toolName: TASK_TOOL_NAME,
    });
  });

  it("F1: fails when a later read shows another request under key `name`", async () => {
    const entry = (await run(swapsRequest(), [ONE_REQUEST])).get(ONE_REQUEST);
    expect(grade(entry)).toBe("failed");
    expect(entry?.error?.message).toContain(
      'key "name" held two different requests'
    );
    expect(entry?.error?.message).toContain("before any answer was sent");
    expect(entry?.details).toMatchObject({
      key: "name",
      firstRequest: FIRST.name,
      laterRequest: OTHER.name,
    });
  });

  it("also passes in a group that answers the request, and fails a new request under the answered key", async () => {
    const answers = { inputResponses: ANSWER };
    // This check sends no answers of its own; a check in its group may.
    const ids: MCPTasksCheckId[] = [ONE_REQUEST, "tasks-status-payload-shape"];
    const fine = await run(defaultTaskPhases(), ids, answers);
    expect(grade(fine.get(ONE_REQUEST))).toBe("passed");
    expect(grade(fine.get("tasks-status-payload-shape"))).toBe("passed");
    const reused = (await run(reusesKey(OTHER), ids, answers)).get(ONE_REQUEST);
    expect(grade(reused)).toBe("failed");
    expect(reused?.error?.message).toContain("after its answer was delivered");
  });

  it("could not run when only one read showed the request", async () => {
    const phases: TaskPhase[] = [
      { status: "input_required", inputRequests: FIRST, pollIntervalMs: 5 },
      DONE,
    ];
    const entry = (await run(phases, [ONE_REQUEST])).get(ONE_REQUEST);
    expect(grade(entry)).toBe("could-not-run");
    expect(entry?.error?.message).toContain("only one tasks/get answer");
  });

  it("could not run, naming the polling error, when the second read fails", async () => {
    const entry = (
      await run([waits(), DONE], [ONE_REQUEST], { failReadsFrom: 2 })
    ).get(ONE_REQUEST);
    expect(grade(entry)).toBe("could-not-run");
    expect(entry?.error?.message).toContain(
      "failed after one tasks/get answer"
    );
    expect(entry?.error?.message).toContain("task store offline");
  });

  it("reads the keys before tasks-cancel-ack-shape cancels the task, when one group runs both", async () => {
    const CANCEL: MCPTasksCheckId = "tasks-cancel-ack-shape";
    // Waits for input until it is cancelled, then no longer asks for anything.
    const phases: TaskPhase[] = [
      {
        status: "input_required",
        inputRequests: FIRST,
        awaitCancel: true,
        polls: 0,
        pollIntervalMs: 5,
      },
      {
        status: "cancelled",
        statusMessage: "Cancelled at the client's request.",
      },
    ];
    const fixture = await serveExtensionTasksFixture({
      tools: { [TASK_TOOL_NAME]: taskTool(phases) },
    });
    closers.push(fixture.close);
    // A full run plans the cancel check its own task. The group runner is what
    // orders the two on one task, so this drives it directly.
    const result = await new TaskGroupRunner({
      ...normalizeMCPTasksConformanceConfig({
        url: fixture.url,
        mcpProtocolVersion: EXTENSION_PROTOCOL_VERSION,
        timeout: 10_000,
        pollTimeoutMs: 1_500,
        checkIds: [ONE_REQUEST, CANCEL],
      } as never),
      toolName: TASK_TOOL_NAME,
    }).run();
    const checks = new Map(result.checks.map((entry) => [entry.id, entry]));
    expect(fixture.tasks()).toHaveLength(1);
    expect([
      grade(checks.get(ONE_REQUEST)),
      checks.get(ONE_REQUEST)?.error?.message,
    ]).toEqual(["passed", undefined]);
    expect(checks.get(ONE_REQUEST)?.details).toMatchObject({ keys: ["name"] });
    expect(grade(checks.get(CANCEL))).toBe("passed");
  });
});

describe.each(INPUT_KEY_CHECKS)(
  "%s: the rows every input key check shares",
  (id) => {
    it("S1: is not applicable when the task never asks for input", async () => {
      const entry = (await run(neverAsks(), [id])).get(id);
      expect(grade(entry)).toBe("not-applicable");
      expect(entry?.error?.message).toContain("never asked for input");
    });

    it("could not run when the task neither finishes nor asks for input before the poll deadline", async () => {
      const entry = (
        await run([{ ...WORKING, polls: 1_000_000 }, DONE], [id], {
          pollTimeoutMs: 300,
        })
      ).get(id);
      expect(grade(entry)).toBe("could-not-run");
      expect(entry?.error?.message).toContain(
        "neither finished nor asked for input within 300ms"
      );
    });

    it("could not run, saying the task waits with no request, when it waits for input with an empty inputRequests", async () => {
      const waitsWithNoRequest: TaskPhase[] = [
        WORKING,
        { status: "input_required", inputRequests: {}, pollIntervalMs: 5 },
      ];
      const entry = (await run(waitsWithNoRequest, [id])).get(id);
      expect(grade(entry)).toBe("could-not-run");
      expect(entry?.error?.message).toContain(
        "is waiting for input (input_required), but no tasks/get answer showed an input request"
      );
    });

    it("could not run, naming the polling error, when tasks/get fails before the task asks for input", async () => {
      const entry = (await run(neverAsks(), [id], { failReadsFrom: 1 })).get(
        id
      );
      expect(grade(entry)).toBe("could-not-run");
      expect(entry?.error?.message).toContain(
        "failed before it asked for input"
      );
      expect(entry?.error?.message).toContain("task store offline");
    });

    it("W1: could not run behind a login wall", async () => {
      const result = await new MCPTasksConformanceTest({
        url: await loginWall(),
        mcpProtocolVersion: EXTENSION_PROTOCOL_VERSION,
        timeout: 5_000,
        toolName: TASK_TOOL_NAME,
        checkIds: [id],
      } as never).run();
      expect(result.checks.map((entry) => [entry.id, grade(entry)])).toEqual([
        [id, "could-not-run"],
      ]);
      expect(result.checks[0]?.details).toMatchObject({
        missingInput: "login",
      });
    });

    it("is not applicable behind a login wall when the run is pinned to a 2025 version", async () => {
      for (const version of ["2025-03-26", "2025-06-18", "2025-11-25"]) {
        const result = await new MCPTasksConformanceTest({
          url: await loginWall(),
          mcpProtocolVersion: version,
          timeout: 5_000,
          toolName: TASK_TOOL_NAME,
          checkIds: [id, "tasks-ttl-shape"],
        } as never).run();
        const grades = Object.fromEntries(
          result.checks.map((entry) => [entry.id, grade(entry)])
        );
        // The older checks keep the suite's login verdict.
        expect(grades, version).toEqual({
          [id]: "not-applicable",
          "tasks-ttl-shape": "could-not-run",
        });
        expect(
          result.checks.find((entry) => entry.id === id)?.error?.message,
          version
        ).toBe("check applies to the extension wire only");
      }
    });

    it("could not run when the tool makes no task", async () => {
      const entry = (
        await run(neverAsks(), [id], { toolName: SYNC_TOOL_NAME })
      ).get(id);
      expect(grade(entry)).toBe("could-not-run");
      expect(entry?.details).toMatchObject({ missingInput: "tasksProbe" });
    });

    it("is not applicable off the extension wire, and reads nothing there", async () => {
      for (const wire of ["legacy", "none"] as const) {
        const checks: MCPTasksCheckResult[] = [];
        await runInputRequestKeyChecks({
          wire,
          createdTaskId: wire === "legacy" ? "task-1" : undefined,
          selected: new Set([id]),
          checks,
          sent: [],
          received: [],
        } as unknown as TaskCheckContext);
        expect(checks.map(grade), wire).toEqual(["not-applicable"]);
      }
    });
  }
);

describe("tasks-input-request-key-not-reused", () => {
  const answers = { inputResponses: ANSWER };
  const result = async (
    phases: TaskPhase[],
    overrides: Record<string, unknown> = answers,
    options?: ExtensionTasksFixtureOptions
  ) => (await run(phases, [NOT_REUSED], overrides, options)).get(NOT_REUSED);

  it("P1: passes when the answered key never comes back and the task completes", async () => {
    const entry = await result(defaultTaskPhases());
    expect([grade(entry), entry?.error?.message]).toEqual([
      "passed",
      undefined,
    ]);
    expect(entry?.details).toMatchObject({ answered: ["name"] });
  });

  it("F1: fails when the task asks a new question under the answered key", async () => {
    const entry = await result(reusesKey(OTHER));
    expect(grade(entry)).toBe("failed");
    expect(entry?.error?.message).toContain(
      'key "name" came back in inputRequests after its answer was delivered'
    );
    expect(entry?.details).toMatchObject({ key: "name", request: OTHER.name });
  });

  it("fails when the answered key comes back with the same request", async () => {
    const entry = await result(reusesKey(FIRST));
    expect(grade(entry)).toBe("failed");
    expect(entry?.error?.message).toContain("came back");
  });

  it("fails when the answered key holds a new request on the next read", async () => {
    const [waiting, , again, done] = reusesKey(OTHER);
    const entry = await result([waiting!, again!, done!]);
    expect(grade(entry)).toBe("failed");
    expect(entry?.error?.message).toContain(
      'key "name" held a new request after its answer was delivered'
    );
  });

  it("W2: could not run when the server refuses the answer", async () => {
    const refused = await result(defaultTaskPhases(), answers, {
      rejectUpdateWithInvalidParams: true,
    });
    expect(grade(refused)).toBe("could-not-run");
    expect(refused?.error?.message).toContain(
      "tasks/update was rejected (-32602"
    );
    expect(refused?.error?.message).toContain("no answer was delivered");
    // An answer that cannot fit the request is the setup to fix.
    const unfit = await result(
      defaultTaskPhases(),
      { inputResponses: { name: { action: "accept", content: { name: 7 } } } },
      { rejectUpdateWithInvalidParams: true }
    );
    expect(grade(unfit)).toBe("could-not-run");
    expect(unfit?.details).toMatchObject({ missingInput: "tasksProbe" });
  });

  it("could not run when no answers are set up, or none matches a requested key", async () => {
    const none = await result(defaultTaskPhases(), {});
    expect(grade(none)).toBe("could-not-run");
    expect(none?.error?.message).toContain("this check has no input answers");
    expect(none?.details).toMatchObject({
      missingInput: "tasksProbe",
      requested: ["name"],
    });
    const unmatched = await result(defaultTaskPhases(), {
      inputResponses: { city: ANSWER.name },
    });
    expect(grade(unmatched)).toBe("could-not-run");
    expect(unmatched?.error?.message).toContain("did not match any key");
  });

  it("could not run, naming the polling error and not the setup, when the second read fails", async () => {
    const entry = await result([waits(), DONE], {
      ...answers,
      failReadsFrom: 2,
    });
    expect(grade(entry)).toBe("could-not-run");
    expect(entry?.error?.message).toContain(
      "polling task ext-task-1 failed before an answer"
    );
    expect(entry?.error?.message).toContain("task store offline");
    expect(entry?.error?.message).not.toContain("Add answers in setup");
    expect(entry?.details).not.toHaveProperty("missingInput");
  });

  it("could not run, without blaming the setup, when the task stops asking before an answer is sent", async () => {
    const asksOnce: TaskPhase = {
      status: "input_required",
      inputRequests: FIRST,
      pollIntervalMs: 5,
    };
    const finished = await result([asksOnce, DONE]);
    expect(grade(finished)).toBe("could-not-run");
    expect(finished?.error?.message).toContain("finished before an answer");
    const stuck = await result(
      [asksOnce, { ...WORKING, polls: 1_000_000 }, DONE],
      { ...answers, pollTimeoutMs: 300 }
    );
    expect(grade(stuck)).toBe("could-not-run");
    expect(stuck?.error?.message).toContain(
      "did not stay waiting for input within 300ms"
    );
    expect(stuck?.details).not.toHaveProperty("missingInput");
  });

  it("could not run when the task does not finish after the answer", async () => {
    const entry = await result([waits(), WORKING]);
    expect(grade(entry)).toBe("could-not-run");
    expect(entry?.error?.message).toContain(
      "did not finish within 1500ms after the answer was delivered"
    );
  });

  it("takes its own tool and answers as a check override", async () => {
    const picked = await run(reusesKey(OTHER), [NOT_REUSED], {
      toolName: SYNC_TOOL_NAME,
      checkOverrides: {
        [NOT_REUSED]: { toolName: TASK_TOOL_NAME, inputResponses: ANSWER },
      },
    });
    expect(grade(picked.get(NOT_REUSED))).toBe("failed");
  });
});

describe("tasks-input-request-keys-unique", () => {
  const answers = { inputResponses: ANSWER };
  const result = async (
    phases: TaskPhase[],
    overrides: Record<string, unknown> = answers,
    options?: ExtensionTasksFixtureOptions
  ) => (await run(phases, [UNIQUE], overrides, options)).get(UNIQUE);

  it("P1: passes when the task asks once, the key never comes back and the task completes", async () => {
    const entry = await result(defaultTaskPhases());
    expect([grade(entry), entry?.error?.message]).toEqual([
      "passed",
      undefined,
    ]);
    expect(entry?.details).toMatchObject({ answered: ["name"] });
  });

  it("F1: fails when the task asks a new question under the answered key", async () => {
    const entry = await result(reusesKey(OTHER));
    expect(grade(entry)).toBe("failed");
    expect(entry?.error?.message).toContain(
      'key "name" came back in inputRequests after its answer was delivered'
    );
    expect(entry?.details).toMatchObject({ reused: { key: "name" } });
  });

  it("F2: fails when a later read shows another request under the key, with or without answers", async () => {
    for (const overrides of [{}, answers]) {
      const entry = await result(swapsRequest(), overrides);
      expect(grade(entry)).toBe("failed");
      expect(entry?.error?.message).toContain(
        'key "name" held two different requests'
      );
      expect(entry?.error?.message).toContain("before any answer was sent");
      expect(entry?.details).toMatchObject({
        swapped: { key: "name", laterRequest: OTHER.name },
      });
    }
  });

  it("names a new request right after the answer once, as a reused key", async () => {
    const [waiting, , again, done] = reusesKey(OTHER);
    const entry = await result([waiting!, again!, done!]);
    expect(grade(entry)).toBe("failed");
    expect(entry?.error?.message).toContain(
      "held a new request after its answer was delivered"
    );
    expect(entry?.error?.message).not.toContain("Also,");
  });

  it("names both problems when one answered key comes back and another holds a new request", async () => {
    const COLOR = {
      method: "elicitation/create",
      params: {
        mode: "form",
        message: "Which color?",
        requestedSchema: {
          type: "object",
          properties: { color: { type: "string" } },
        },
      },
    };
    const SHADE = {
      ...COLOR,
      params: { ...COLOR.params, message: "Which shade?" },
    };
    const both = {
      inputResponses: {
        ...ANSWER,
        color: { action: "accept", content: { color: "red" } },
      },
    };
    const phases: TaskPhase[] = [
      {
        status: "input_required",
        inputRequests: { ...FIRST, color: COLOR },
        awaitInputKeys: ["name", "color"],
        pollIntervalMs: 5,
      },
      WORKING,
      // `name` is back with the same request; `color` holds another one.
      {
        status: "input_required",
        pollIntervalMs: 5,
        polls: 1_000,
        extra: { inputRequests: { ...FIRST, color: SHADE } },
      },
      DONE,
    ];
    const entry = await result(phases, both);
    expect(grade(entry)).toBe("failed");
    expect(entry?.error?.message).toContain(
      'key "color" held two different requests'
    );
    expect(entry?.error?.message).toContain('Also, key "name" came back');
    expect(entry?.details).toMatchObject({
      swapped: { key: "color" },
      reused: { key: "name" },
    });
  });

  it("W2: could not run when the server refuses the answer", async () => {
    const entry = await result(defaultTaskPhases(), answers, {
      rejectUpdateWithInvalidParams: true,
    });
    expect(grade(entry)).toBe("could-not-run");
    expect(entry?.error?.message).toContain("no answer was delivered");
  });

  it("could not run with no answers when nothing wrong was seen", async () => {
    const entry = await result(defaultTaskPhases(), {});
    expect(grade(entry)).toBe("could-not-run");
    expect(entry?.details).toMatchObject({ missingInput: "tasksProbe" });
  });

  it("gives the same grades as the two checks it joins, from one task", async () => {
    const ids = [UNIQUE, NOT_REUSED, ONE_REQUEST];
    const grades = async (phases: TaskPhase[]) =>
      Object.fromEntries(
        [...(await run(phases, ids, answers))].map(([id, entry]) => [
          id,
          grade(entry),
        ])
      );
    expect(await grades(defaultTaskPhases())).toEqual({
      [UNIQUE]: "passed",
      [NOT_REUSED]: "passed",
      [ONE_REQUEST]: "passed",
    });
    expect(await grades(reusesKey(FIRST))).toEqual({
      [UNIQUE]: "failed",
      [NOT_REUSED]: "failed",
      [ONE_REQUEST]: "passed",
    });
    expect(await grades(swapsRequest())).toEqual({
      [UNIQUE]: "failed",
      [NOT_REUSED]: "passed",
      [ONE_REQUEST]: "failed",
    });
  });
});

describe("what the input key checks compare, and when the run stops", () => {
  const answers = { inputResponses: ANSWER };

  it("passes all three checks when only params._meta changes from one read to the next", async () => {
    const ids = [ONE_REQUEST, NOT_REUSED, UNIQUE];
    const phases: TaskPhase[] = [
      WORKING,
      {
        status: "input_required",
        inputRequests: stamped("00f067aa0ba902b7"),
        pollIntervalMs: 5,
      },
      waits(stamped("b7ad6b7169203331")),
      // tasks/update is eventually consistent: the answered request may still show, stamped anew.
      {
        status: "input_required",
        pollIntervalMs: 5,
        polls: 4,
        extra: { inputRequests: stamped("53995c3f42cd8ad8") },
      },
      DONE,
    ];
    const results = await run(phases, ids, answers);
    for (const id of ids) {
      expect([
        id,
        grade(results.get(id)),
        results.get(id)?.error?.message,
      ]).toEqual([id, "passed", undefined]);
    }
  });

  it("passes, and reads on to the result, when an answered roots/list with no params shows again with only params._meta", async () => {
    const ids: MCPTasksCheckId[] = [
      ONE_REQUEST,
      NOT_REUSED,
      UNIQUE,
      "tasks-inline-result",
    ];
    const phases: TaskPhase[] = [
      waits(ROOTS),
      {
        status: "input_required",
        pollIntervalMs: 5,
        polls: 4,
        extra: { inputRequests: TRACED_ROOTS },
      },
      DONE,
    ];
    const results = await run(phases, ids, {
      inputResponses: { name: { roots: [] } },
    });
    for (const id of ids) {
      expect([
        id,
        grade(results.get(id)),
        results.get(id)?.error?.message,
      ]).toEqual([id, "passed", undefined]);
    }
  });

  it("stops reading and fails at once when an answered key holds a new request", async () => {
    // Right after the answer, key `name` holds another request, for good.
    const phases: TaskPhase[] = [
      waits(),
      {
        status: "input_required",
        pollIntervalMs: 5,
        extra: { inputRequests: OTHER },
      },
    ];
    const startedAt = Date.now();
    const results = await run(
      phases,
      [NOT_REUSED, UNIQUE, "tasks-inline-result"],
      { ...answers, pollTimeoutMs: 4_000 }
    );
    // A few reads show the new request; the run used to read on until the time limit.
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(grade(results.get(NOT_REUSED))).toBe("failed");
    expect(results.get(NOT_REUSED)?.error?.message).toContain(
      'key "name" held a new request after its answer was delivered'
    );
    expect(grade(results.get(UNIQUE))).toBe("failed");
    const inline = results.get("tasks-inline-result");
    expect(grade(inline)).toBe("could-not-run");
    expect(inline?.error?.message).toContain(
      'The server put a new request under keys this run already answered: ["name"]'
    );
  });

  it("still waits when the answered key shows its old request after the answer", async () => {
    const phases: TaskPhase[] = [
      waits(),
      {
        status: "input_required",
        pollIntervalMs: 5,
        polls: 6,
        extra: { inputRequests: FIRST },
      },
      DONE,
    ];
    const entry = (await run(phases, [UNIQUE], answers)).get(UNIQUE);
    expect([grade(entry), entry?.error?.message]).toEqual([
      "passed",
      undefined,
    ]);
  });

  it.each([NOT_REUSED, UNIQUE])(
    "%s: could not run, naming the key and the setup, when the task waits on a key it has no answer for",
    async (id) => {
      const later: TaskPhase[] = [
        waits(),
        {
          status: "input_required",
          inputRequests: { confirm: CONFIRM },
          awaitInputKeys: ["confirm"],
          pollIntervalMs: 5,
        },
        DONE,
      ];
      const atOnce: TaskPhase[] = [
        {
          status: "input_required",
          inputRequests: { ...FIRST, confirm: CONFIRM },
          awaitInputKeys: ["name", "confirm"],
          pollIntervalMs: 5,
        },
        DONE,
      ];
      for (const phases of [later, atOnce]) {
        const entry = (
          await run(phases, [id], { ...answers, pollTimeoutMs: 20_000 })
        ).get(id);
        expect(grade(entry)).toBe("could-not-run");
        expect(entry?.error?.message).toBe(
          'The task is waiting for input under "confirm", but this check has no answer for that key. Add an answer for it in setup, then run again.'
        );
        expect(entry?.details).toMatchObject({
          answered: ["name"],
          requested: ["confirm"],
          missingInput: "tasksProbe",
        });
      }
    }
  );

  it("says the server rejected an answer, not that a time limit was reached", async () => {
    // The answered `name` still shows next to `confirm`: it is not this update's to answer.
    const phases: TaskPhase[] = [
      waits(),
      {
        status: "input_required",
        inputRequests: { confirm: CONFIRM },
        extra: { inputRequests: { ...FIRST, confirm: CONFIRM } },
        pollIntervalMs: 5,
      },
    ];
    const answering = (ok: unknown) => ({
      inputResponses: {
        ...ANSWER,
        confirm: { action: "accept", content: { ok } },
      },
      pollTimeoutMs: 20_000,
      rejectUpdate: 2,
    });
    const ids: MCPTasksCheckId[] = [NOT_REUSED, UNIQUE, "tasks-inline-result"];
    const startedAt = Date.now();
    const fits = await run(phases, ids, answering(true));
    const unfit = await run(phases, ids, answering("yes"));
    // tasks-inline-result says the same when the first answer is rejected.
    const first = await run([waits(), DONE], ["tasks-inline-result"], {
      inputResponses: ANSWER,
      pollTimeoutMs: 20_000,
      rejectUpdate: 1,
    });
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    for (const inline of [
      fits.get("tasks-inline-result"),
      first.get("tasks-inline-result"),
    ]) {
      expect(grade(inline)).toBe("could-not-run");
      expect(inline?.error?.message).toMatch(
        /^tasks\/update was rejected \(-32602: .*\), so the task stayed waiting for input and never reached a terminal status; check the configured inputResponses$/
      );
    }
    expect(unfit.get("tasks-inline-result")?.details).toMatchObject({
      answered: ["confirm"],
      missingInput: "tasksProbe",
    });
    for (const id of [NOT_REUSED, UNIQUE]) {
      expect(grade(fits.get(id))).toBe("could-not-run");
      expect(fits.get(id)?.error?.message).toContain(
        "tasks/update was rejected (-32602"
      );
      expect(fits.get(id)?.error?.message).toContain(
        'so the answer to "confirm" was not delivered; check the configured inputResponses'
      );
      expect(fits.get(id)?.details).not.toHaveProperty("missingInput");
      // An answer that cannot fit the request is the setup to fix.
      expect([grade(unfit.get(id)), unfit.get(id)?.error?.message]).toEqual([
        "could-not-run",
        'The server rejected your input answers, so the answer to "confirm" was not delivered. Fix the answers in setup, then run again.',
      ]);
      expect(unfit.get(id)?.details).toMatchObject({
        answered: ["confirm"],
        missingInput: "tasksProbe",
      });
    }
  });

  it("tasks-inline-result names the key with no answer, not a time limit, when the run stops on it", async () => {
    const later: TaskPhase[] = [
      waits(),
      {
        status: "input_required",
        inputRequests: { confirm: CONFIRM },
        awaitInputKeys: ["confirm"],
        pollIntervalMs: 5,
      },
      DONE,
    ];
    const cases: Array<[TaskPhase[], Record<string, unknown>, string]> = [
      // An answer went to `name`, but setup has none for `confirm`.
      [later, { inputResponses: ANSWER }, "confirm"],
      // No answers at all, or none for the key the task asked for.
      [[waits(), DONE], {}, "name"],
      [
        [waits(), DONE],
        { inputResponses: { other: { action: "accept", content: {} } } },
        "name",
      ],
    ];
    for (const [phases, config, key] of cases) {
      const entry = (
        await run(phases, ["tasks-inline-result"], {
          ...config,
          pollTimeoutMs: 20_000,
        })
      ).get("tasks-inline-result");
      expect([grade(entry), entry?.error?.message]).toEqual([
        "could-not-run",
        `The task is waiting for input under "${key}", but this check has no answer for that key. Add an answer for it in setup, then run again.`,
      ]);
      expect(entry?.details).toMatchObject({
        requested: [key],
        missingInput: "tasksProbe",
      });
    }
  });
});
