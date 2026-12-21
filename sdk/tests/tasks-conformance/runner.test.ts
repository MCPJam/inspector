import { beforeEach, describe, expect, it, vi, afterEach } from "vitest";
import {
  MCPTasksConformanceTest,
  MCP_TASKS_CHECK_IDS,
  decideOutcome,
  failedTaskLacksStatusMessage,
  findDeclarationViolations,
  findRawTaskStates,
  sentRequestIds,
  validateCompletionAck,
  pickProbeTool,
  resolveProbeTool,
  validateCreateTaskShape,
  validateTaskTtlShape,
  validateTaskStatusPayload,
} from "../../src/tasks-conformance/index.js";
import type { MCPTasksCheckResult } from "../../src/tasks-conformance/index.js";
import * as operations from "../../src/operations.js";
import type { MCPServerConfig } from "../../src/mcp-client-manager/index.js";
import {
  isMissingInputCheck,
  missingInputForCheck,
  missingInputMessage,
  noTaskCreatedMessage,
} from "../../src/conformance-input.js";
import { scoreFromTasksResult } from "../../src/conformance-score.js";

let activeFetch: typeof fetch | undefined;

const EXT_ID = "io.modelcontextprotocol/tasks";
const CAPS_META_KEY = "io.modelcontextprotocol/clientCapabilities";

function extensionDeclaration() {
  return { [CAPS_META_KEY]: { extensions: { [EXT_ID]: {} } } };
}

/**
 * The live `rpcLogger` of the run in progress. The runner reads the outbound
 * rpc log to tell "the server never answered" apart from "the request never
 * left the process", so a fake seam that wants to model the FORMER has to
 * announce its send the way a real transport would.
 */
let activeRpcLogger: ((event: unknown) => void) | undefined;

/** Announce an outbound request on the run's rpc log, as a transport would. */
function logSend(method: string) {
  activeRpcLogger?.({
    direction: "send",
    message: { method, params: {} },
    serverId: "srv",
  });
}

/**
 * Runs the conformance test against a fake connection by standing in for
 * `withEphemeralClient`, which is where the runner gets its manager.
 */
function runAgainst(
  manager: Record<string, unknown>,
  options: {
    config?: Record<string, unknown>;
    sentMessages?: unknown[];
    receivedMessages?: unknown[];
  } = {}
) {
  vi.spyOn(operations, "withEphemeralClient").mockImplementation((async (
    _config: MCPServerConfig,
    fn: unknown,
    opts: unknown
  ) => {
    const { rpcLogger } = (opts ?? {}) as { rpcLogger?: (e: unknown) => void };
    activeRpcLogger = rpcLogger;
    activeFetch = _config.baseFetch;
    for (const message of options.sentMessages ?? []) {
      rpcLogger?.({ direction: "send", message, serverId: "srv" });
    }
    for (const message of options.receivedMessages ?? []) {
      rpcLogger?.({ direction: "receive", message, serverId: "srv" });
    }
    return (fn as (m: unknown, id: string) => Promise<unknown>)(manager, "srv");
  }) as never);

  return new MCPTasksConformanceTest({
    url: "https://example.test/mcp",
    ...(options.config ?? {}),
  } as never).run();
}

function statusMap(
  result: Awaited<ReturnType<MCPTasksConformanceTest["run"]>>
) {
  return Object.fromEntries(result.checks.map((c) => [c.id, c.status]));
}

function extensionManager(overrides: Record<string, unknown> = {}) {
  const task = {
    taskId: "task-1",
    status: "completed",
    createdAt: "2026-07-27T00:00:00Z",
    lastUpdatedAt: "2026-07-27T00:00:01Z",
    ttlMs: 60_000,
    pollIntervalMs: 1,
    result: { content: [{ type: "text", text: "done" }] },
  };

  return {
    getTasksSupport: () => ({
      wire: "extension",
      toolCalls: true,
      list: false,
      cancel: true,
      update: true,
      inlineResult: true,
    }),
    getNegotiatedProtocolVersion: () => "2026-07-28",
    getServerCapabilities: () => ({ tools: {}, extensions: { [EXT_ID]: {} } }),
    listTools: async () => ({ tools: [{ name: "long_job", inputSchema: {} }] }),
    // A conformant server only creates a task when the call declared
    // eligibility; an undeclared call is answered normally.
    executeTool: async (
      _serverId: string,
      _toolName: string,
      _args: unknown,
      options?: { allowTaskResult?: boolean }
    ) =>
      options?.allowTaskResult
        ? { resultType: "task", taskId: "task-1" }
        : { resultType: "complete", content: [{ type: "text", text: "sync" }] },
    // The Mcp-Name check reads the headers the transport actually sent, so the
    // fake performs the routed HTTP round trip its real counterpart would.
    getTaskExt: async (_serverId: string, taskId: string) => {
      await (activeFetch ?? fetch)("https://example.test/mcp", {
        method: "POST",
        headers: { "mcp-name": taskId, "mcp-method": "tasks/get" },
        body: "{}",
      });
      // A conformant server knows exactly the ids it issued and answers -32602
      // for anything else (tasks.md:795, a MUST for `tasks/get`).
      if (taskId !== "task-1") throw rpcErrorValue(-32602, "unknown task");
      return task;
    },
    // Both mutating methods: an empty ack for the real task, -32602 for an id
    // the server never issued (a SHOULD there, but the conformant answer).
    updateTask: async (_serverId: string, taskId: string) => {
      if (taskId !== "task-1") throw rpcErrorValue(-32602, "unknown task");
      return { resultType: "complete" };
    },
    cancelTaskExt: async (_serverId: string, taskId: string) => {
      if (taskId !== "task-1") throw rpcErrorValue(-32602, "unknown task");
      return { resultType: "complete" };
    },
    // The 2025-11-25 reads, for tests that put the run on the legacy wire.
    // There `-32602` for an unknown id is a MUST on all three
    // (2025-11-25 tasks.mdx:766-768).
    getTask: async (_serverId: string, taskId: string) => {
      if (taskId !== "task-1") throw rpcErrorValue(-32602, "unknown task");
      return { taskId, status: "completed", ttl: 60_000 };
    },
    getTaskResult: async (_serverId: string, taskId: string) => {
      if (taskId !== "task-1") throw rpcErrorValue(-32602, "unknown task");
      return { content: [] };
    },
    cancelTask: async (_serverId: string, taskId: string) => {
      if (taskId !== "task-1") throw rpcErrorValue(-32602, "unknown task");
      return { taskId, status: "cancelled", ttl: 60_000 };
    },
    // A conformant server refuses EVERY undeclared task request with -32021
    // (ext-tasks tasks.md:797-799), including a task-filtered
    // subscriptions/listen.
    //
    // The seam is `getManagedClient().requestWithSchema`, not
    // `getClient().request`: the schema-less overload cannot carry a `tasks/*`
    // method on the 2026 wire (it has no era-registry result entry and throws
    // locally), so the probes ride the explicit-schema seam — the same one
    // `tasks-ext.ts` uses for the DECLARING calls, minus the declaration.
    getManagedClient: () => ({
      requestWithSchema: async () => {
        throw missingCapabilityError();
      },
    }),
    // The listen check asks this before it opens a task stream. This fake
    // has no stream to open.
    supportsTaskDeclaredListen: () => false,
    ...overrides,
  } as Record<string, unknown>;
}

/**
 * A raw request seam whose behavior is set per JSON-RPC method. Anything not
 * listed gets the conformant answer: rejected with -32021.
 */
function undeclaredSeam(perMethod: Record<string, () => unknown>) {
  return () => ({
    requestWithSchema: async (payload: { method: string }) => {
      const behavior = perMethod[payload.method];
      if (behavior) return behavior();
      throw missingCapabilityError();
    },
  });
}

function rpcErrorValue(code: number, message: string) {
  return Object.assign(new Error(message), { code });
}

/**
 * The conformant -32021. It carries `error.data.requiredCapabilities` because
 * the core schema REQUIRES that member — a rejection that names nothing tells a
 * client it is missing something without saying what.
 *
 * The value is a `ClientCapabilities` OBJECT, not a list of capability names:
 * `MissingRequiredClientCapabilityError.error.data.requiredCapabilities` is
 * `$ref: "#/$defs/ClientCapabilities"` in 2026-07-28. This fixture carried the
 * array form — a pre-final draft shape — until the check that reads it started
 * grading the schema's shape rather than accepting whatever was there.
 */
const REQUIRED_CAPABILITIES = { extensions: { [EXT_ID]: {} } };

function missingCapabilityError() {
  return Object.assign(new Error("missing capability"), {
    code: -32021,
    data: { requiredCapabilities: REQUIRED_CAPABILITIES },
  });
}

function rpcError(code: number, message = "nope") {
  return () => {
    throw Object.assign(new Error(message), { code });
  };
}

function undeclaredCheck(
  result: Awaited<ReturnType<MCPTasksConformanceTest["run"]>>
) {
  return result.checks.find(
    (c) => c.id === "tasks-undeclared-capability-rejected"
  );
}

// The fake transport uses each run's configured fetch; its network leaf
// resolves locally.
beforeEach(() => {
  activeFetch = undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 }))
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("declaration hygiene", () => {
  it("flags params.task outside the legacy wire", () => {
    const sent = [
      { method: "tools/call", params: { name: "t", task: { ttl: 1000 } } },
    ];
    expect(findDeclarationViolations("legacy", sent)).toEqual([]);
    expect(findDeclarationViolations("extension", sent)).toHaveLength(1);
    expect(findDeclarationViolations("none", sent)[0]).toContain("params.task");
  });

  it("flags the extension declaration outside the extension wire", () => {
    const sent = [
      {
        method: "tasks/get",
        params: { taskId: "t", _meta: extensionDeclaration() },
      },
    ];
    expect(findDeclarationViolations("extension", sent)).toEqual([]);
    expect(findDeclarationViolations("legacy", sent)[0]).toContain(EXT_ID);
    expect(findDeclarationViolations("none", sent)).toHaveLength(1);
  });

  it("ignores unrelated _meta keys", () => {
    const sent = [
      {
        method: "tools/call",
        params: { name: "t", _meta: { "io.modelcontextprotocol/other": {} } },
      },
    ];
    expect(findDeclarationViolations("none", sent)).toEqual([]);
  });
});

describe("findRawTaskStates", () => {
  const frame = (id: number, taskId: string, status: string, extra = {}) => ({
    jsonrpc: "2.0",
    id,
    result: { taskId, status, ...extra },
  });
  /** Every id the cases below use for a `tasks/get`. */
  const GETS = new Set(["1", "2", "3", "4"]);

  it("returns EVERY frame for the task, in wire order", () => {
    // Not just the last: a run that drives past an `input_required` gate
    // observes several statuses, and grading only the final one would let a
    // malformed mid-flight frame pass behind a well-formed terminal one.
    const states = findRawTaskStates(
      [
        frame(1, "t1", "working"),
        frame(2, "t2", "working"),
        frame(3, "t1", "input_required"),
        frame(4, "t1", "completed", { result: {} }),
      ],
      "t1",
      GETS
    );
    expect(states.map((state) => state.status)).toEqual([
      "working",
      "input_required",
      "completed",
    ]);
  });

  it("ignores frames for another task and non-task results", () => {
    expect(findRawTaskStates([frame(1, "t2", "working")], "t1", GETS)).toEqual(
      []
    );
    expect(
      findRawTaskStates(
        [{ jsonrpc: "2.0", id: 1, result: { tools: [] } }],
        "t1",
        GETS
      )
    ).toEqual([]);
  });

  it("KEEPS a payload whose status is missing or not a string", () => {
    // Dropping these turned a violation into a non-observation: the check then
    // reported `could-not-run` ("we never saw a task state") about a server
    // that answered `tasks/get` with a malformed Task. A `tasks/get` response
    // IS a Task, and request-id membership already identifies it as one, so
    // the status no longer has to be well formed for the frame to be graded.
    expect(
      findRawTaskStates(
        [{ jsonrpc: "2.0", id: 1, result: { taskId: "t1" } }],
        "t1",
        GETS
      )
    ).toHaveLength(1);
    expect(
      findRawTaskStates(
        [{ jsonrpc: "2.0", id: 1, result: { taskId: "t1", status: 42 } }],
        "t1",
        GETS
      )
    ).toHaveLength(1);
  });

  it("excludes the tools/call creation frame, which is a bare Task", () => {
    // A `CreateTaskResult` carries `taskId` and `status` and — correctly — no
    // `result`/`error`/`inputRequests`. Matching on shape alone swept it in, so
    // a server that created an already-`completed` task failed the status
    // payload check even though every `tasks/get` it answered was well formed.
    const states = findRawTaskStates(
      [
        // id 9 is the `tools/call`, not a `tasks/get`.
        {
          jsonrpc: "2.0",
          id: 9,
          result: { resultType: "task", taskId: "t1", status: "completed" },
        },
        frame(1, "t1", "completed", { result: { content: [] } }),
      ],
      "t1",
      GETS
    );
    expect(states).toHaveLength(1);
    expect(states[0].result).toBeDefined();
  });

  it("sentRequestIds collects only the ids of the named method", () => {
    const ids = sentRequestIds(
      [
        { jsonrpc: "2.0", id: 9, method: "tools/call" },
        { jsonrpc: "2.0", id: 1, method: "tasks/get" },
        { jsonrpc: "2.0", id: "2", method: "tasks/get" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
      ],
      "tasks/get"
    );
    // Ids compare as strings: JSON-RPC permits either type, and a run that
    // numbered its requests must not miss a server echoing them as strings.
    expect([...ids].sort()).toEqual(["1", "2"]);
  });
});

describe("task status is judged, not coerced", () => {
  // `Task.status` is REQUIRED and a closed enum of five values. Reading it
  // through `String(...)` accepted anything and fell through to a silent pass:
  // `undefined` became "undefined", `42` became "42", and a plausible typo like
  // "complete" or "in_progress" sailed past the switch's `default`.
  it("rejects a missing status", () => {
    const verdict = validateTaskStatusPayload({ taskId: "t1" });
    expect(verdict.violations[0]).toContain("required `status`");
  });

  it("rejects a non-string status, naming the type", () => {
    expect(
      validateTaskStatusPayload({ taskId: "t1", status: 42 }).violations[0]
    ).toContain("must be a string");
  });

  it("rejects an unrecognised status, including near-miss typos", () => {
    for (const status of ["complete", "in_progress", "done", ""]) {
      const verdict = validateTaskStatusPayload({ taskId: "t1", status });
      expect(verdict.violations.join(" ")).toContain("must be one of");
    }
  });

  it("accepts every member of the enum", () => {
    for (const status of ["working", "cancelled"]) {
      expect(
        validateTaskStatusPayload({
          taskId: "t1",
          resultType: "complete",
          status,
        }).violations
      ).toEqual([]);
    }
    // The three with payload obligations still get them enforced.
    expect(
      validateTaskStatusPayload({
        taskId: "t1",
        resultType: "complete",
        status: "completed",
      }).violations[0]
    ).toContain("`result`");
  });
});

describe("completion acknowledgements", () => {
  it("rejects a non-object ack, which once read as an empty one", () => {
    // `isRecord(ack) ? keys : []` made `"ok"` produce an empty extras list —
    // a PASS from the check whose whole job is to confirm the acknowledgement.
    for (const ack of ["ok", 42, null, true]) {
      expect(
        validateCompletionAck(ack, "tasks/update").violations[0]
      ).toContain("did not return a result object");
    }
  });

  it("rejects task state smuggled into the ack", () => {
    expect(
      validateCompletionAck(
        { resultType: "complete", status: "completed" },
        "tasks/cancel"
      ).violations[0]
    ).toContain("status");
  });

  it("rejects a present-but-wrong resultType, which misdirects the client", () => {
    expect(
      validateCompletionAck({ resultType: "task" }, "tasks/update")
        .violations[0]
    ).toContain('rather than "complete"');
  });

  it("names the raw frame's wrong resultType, not the decoded one", () => {
    // The v2 client consumes `resultType`, so the decoded ack has none; the
    // message must quote what the server actually sent.
    expect(
      validateCompletionAck({}, "tasks/update", { resultType: "task" })
        .violations[0]
    ).toContain('resultType "task" rather than "complete"');
  });

  it("FAILS an absent resultType when the raw frame proves it was absent", () => {
    // `UpdateTaskResult` marks the member required. Nothing else grades it:
    // the Tasks suite runs its own runner, which installs no wire recorder, so
    // `wire-schema-valid` never sees this frame. Deferring to it left the
    // requirement with no verdict anywhere.
    const verdict = validateCompletionAck({}, "tasks/update", {});
    expect(verdict.violations[0]).toContain("UpdateTaskResult");
    expect(verdict.warnings).toEqual([]);
  });

  it("does not judge resultType when there is no raw frame", () => {
    // The decoded ack cannot answer the question: the v2 client consumes
    // `resultType` on the way through, so its absence here is evidence about
    // our client, not about the server.
    expect(validateCompletionAck({}, "tasks/update")).toEqual({
      violations: [],
      warnings: [],
    });
  });

  it("passes when the raw frame carries the required resultType", () => {
    expect(
      validateCompletionAck({}, "tasks/cancel", { resultType: "complete" })
    ).toEqual({ violations: [], warnings: [] });
  });

  it("accepts the conformant ack, envelope members and all", () => {
    expect(
      validateCompletionAck(
        { resultType: "complete", _meta: { trace: "x" } },
        "tasks/cancel"
      )
    ).toEqual({ violations: [], warnings: [] });
  });
});

describe("shape validators", () => {
  it("reads a failed task without a readable statusMessage as lacking one", () => {
    for (const statusMessage of [undefined, null, 42, "", "  "]) {
      expect(
        failedTaskLacksStatusMessage({ status: "failed", statusMessage })
      ).toBe(true);
    }
    expect(
      failedTaskLacksStatusMessage({ status: "failed", statusMessage: "boom" })
    ).toBe(false);
    expect(failedTaskLacksStatusMessage({ status: "completed" })).toBe(false);
  });

  it("requires a flat CreateTaskResult; extra fields are not judged", () => {
    expect(
      validateCreateTaskShape({ resultType: "task", taskId: "t" })
    ).toEqual({ violations: [], warnings: [] });
    // Present-but-wrong discriminator misleads the client: a violation.
    expect(
      validateCreateTaskShape({ resultType: "complete", taskId: "t" })
        .violations[0]
    ).toContain("resultType");
    // ABSENT discriminator is equally a violation (tasks.md:102). It is the
    // ONLY signal separating a CreateTaskResult from a standard result, and
    // this SDK discriminates on it, so omitting it makes the task invisible.
    const noDiscriminator = validateCreateTaskShape({ taskId: "t" });
    expect(noDiscriminator.warnings).toEqual([]);
    expect(noDiscriminator.violations[0]).toContain("resultType");
    expect(
      validateCreateTaskShape({ resultType: "task" }).violations[0]
    ).toContain("taskId");
    // A redundant nested `task` object is an extra field the spec does not
    // forbid: an otherwise-valid flat result passes clean.
    expect(
      validateCreateTaskShape({
        resultType: "task",
        taskId: "t",
        task: { taskId: "t" },
      })
    ).toEqual({ violations: [], warnings: [] });
  });

  it("enforces era-native ttl fields; the other era's field neither fails nor stands in", () => {
    expect(validateTaskTtlShape("extension", { ttlMs: null })).toEqual({
      violations: [],
      warnings: [],
    });
    // `ttl` beside a missing `ttlMs`: the missing era-native field is the
    // only violation — the extra legacy field alone must not fail.
    const mixed = validateTaskTtlShape("extension", { ttl: 5 });
    expect(mixed.violations).toHaveLength(1);
    expect(mixed.warnings).toEqual([]);
    expect(validateTaskTtlShape("extension", { ttlMs: null, ttl: 5 })).toEqual({
      violations: [],
      warnings: [],
    });
    expect(validateTaskTtlShape("legacy", { ttl: 5 })).toEqual({
      violations: [],
      warnings: [],
    });
    // 2025-11-25 `Task.ttl: number | null`: null is "unlimited" (schema.ts:1378).
    expect(validateTaskTtlShape("legacy", { ttl: null })).toEqual({
      violations: [],
      warnings: [],
    });
    for (const ttl of ["60000", true, {}]) {
      expect(validateTaskTtlShape("legacy", { ttl }).violations).toEqual([
        "legacy task ttl must be a number or null",
      ]);
    }
    // `ttl` is required on the 2025-11-25 `Task` (schema.json lists it in
    // `required`). A task without it fails; the other wire's `ttlMs` does not
    // stand in for it, and is named so the report says what was sent instead.
    expect(validateTaskTtlShape("legacy", {}).violations).toEqual([
      "legacy task ttl is required (a number, or null for unlimited)",
    ]);
    expect(validateTaskTtlShape("legacy", { ttlMs: 5 }).violations).toEqual([
      "legacy task ttl is required (a number, or null for unlimited); this task carries the extension wire's ttlMs instead",
    ]);
  });
});

describe("pickProbeTool", () => {
  const tools = [
    { name: "plain", inputSchema: {} },
    {
      name: "optional_task",
      inputSchema: {},
      execution: { taskSupport: "optional" },
    },
    {
      name: "required_task",
      inputSchema: {},
      execution: { taskSupport: "required" },
    },
  ] as never[];

  it("prefers required over optional, and honors an explicit name", () => {
    expect(pickProbeTool(tools)?.name).toBe("required_task");
    expect(pickProbeTool(tools, "plain")?.name).toBe("plain");
    expect(pickProbeTool([tools[0]])).toBeUndefined();
  });

  describe("resolveProbeTool", () => {
    it("auto-selects on the legacy wire, where taskSupport still exists", () => {
      const resolved = resolveProbeTool("legacy", tools);
      expect(resolved.tool?.name).toBe("required_task");
      expect(resolved.reason).toBeUndefined();
    });

    it("blocks on the extension wire, naming the flag and why auto-selection cannot work", () => {
      const resolved = resolveProbeTool("extension", [tools[0]]);
      expect(resolved.tool).toBeUndefined();
      expect(resolved.blocking).toBe(true);
      expect(resolved.reason).toContain("--tool-name");
      expect(resolved.reason).toContain("execution.taskSupport");
      expect(resolved.reason).toContain("2026-07-28");
      // It points at what the server does list.
      expect(resolved.reason).toContain("plain");
    });

    it("blocks on a legacy server with no task-capable tool", () => {
      const resolved = resolveProbeTool("legacy", [tools[0]]);
      expect(resolved.blocking).toBe(true);
      expect(resolved.reason).toContain("execution.taskSupport");
    });

    it("blocks — naming the tool — when the requested name is not listed", () => {
      const resolved = resolveProbeTool("extension", tools, "typo_task");
      expect(resolved.tool).toBeUndefined();
      expect(resolved.blocking).toBe(true);
      expect(resolved.reason).toContain('"typo_task"');
      expect(resolved.reason).toContain("is not listed by this server");
      expect(resolved.reason).toContain("required_task");
    });

    it("blocks a named legacy tool with no taskSupport, naming the tools that can", () => {
      const resolved = resolveProbeTool("legacy", tools, "plain");
      expect(resolved.tool).toBeUndefined();
      expect(resolved.blocking).toBe(true);
      expect(resolved.reason).toContain('"plain"');
      expect(resolved.reason).toContain("tasks.mdx:115");
      expect(resolved.reason).toContain("optional_task, required_task");
      expect(resolved.setupMessage).toBe(
        '"plain" has no taskSupport, so it can\'t run as a task. Select a tool that can in setup (optional_task, required_task), then run again.'
      );
    });

    it("blocks a named legacy tool whose taskSupport is forbidden", () => {
      const forbidden = {
        name: "no_tasks",
        inputSchema: {},
        execution: { taskSupport: "forbidden" },
      } as never;
      const resolved = resolveProbeTool("legacy", [forbidden], "no_tasks");
      expect(resolved.tool).toBeUndefined();
      expect(resolved.blocking).toBe(true);
      expect(resolved.setupMessage).toBe(
        '"no_tasks" has taskSupport "forbidden", so it can\'t run as a task, and no tool on this server can. Add taskSupport to a tool, then run again.'
      );
    });

    it("still resolves a named tool on the extension wire, where taskSupport is stripped", () => {
      expect(resolveProbeTool("extension", tools, "plain").tool?.name).toBe(
        "plain"
      );
    });

    it("is NOT blocking when there is no tasks wire at all", () => {
      const resolved = resolveProbeTool("none", tools);
      expect(resolved.tool).toBeUndefined();
      expect(resolved.blocking).toBe(false);
      expect(resolved.reason).toContain("no tasks wire");
    });
  });
});

describe("decideOutcome", () => {
  const check = (
    status: MCPTasksCheckResult["status"],
    skipReason?: MCPTasksCheckResult["skipReason"]
  ) =>
    ({
      id: "tasks-ttl-shape",
      category: "lifecycle",
      title: "t",
      description: "d",
      status,
      durationMs: 0,
      ...(skipReason ? { skipReason } : {}),
      ...(status === "skipped" ? { error: { message: "why" } } : {}),
    }) as MCPTasksCheckResult;

  it("passes only when every selected check produced a verdict", () => {
    expect(decideOutcome([check("passed")]).outcome).toBe("passed");
    // An inapplicable check establishes nothing but leaves nothing untested.
    expect(
      decideOutcome([check("passed"), check("skipped", "not-applicable")])
        .outcome
    ).toBe("passed");
  });

  it("never lets a check that could not run add up to a pass", () => {
    const verdict = decideOutcome([
      check("passed"),
      check("skipped", "could-not-run"),
    ]);
    expect(verdict.outcome).toBe("incomplete");
    expect(verdict.incompleteReason).toContain("1 of 2");
    expect(verdict.incompleteReason).toContain("why");
  });

  it("reports a violation as failed even when other checks did not run", () => {
    expect(
      decideOutcome([check("failed"), check("skipped", "could-not-run")])
        .outcome
    ).toBe("failed");
  });

  it("treats an empty selection as incomplete rather than vacuously green", () => {
    expect(decideOutcome([]).outcome).toBe("incomplete");
  });
});

describe("MCPTasksConformanceTest", () => {
  it("runs the extension wire suite end to end, failing nothing", async () => {
    const result = await runAgainst(extensionManager(), {
      config: { toolName: "long_job", pollTimeoutMs: 1000 },
      sentMessages: [
        {
          method: "tools/call",
          params: { name: "long_job", _meta: extensionDeclaration() },
        },
        {
          id: 2,
          method: "tasks/get",
          params: { taskId: "task-1", _meta: extensionDeclaration() },
        },
      ],
      // The raw frame `tasks-status-payload-shape` reads; a fake manager
      // produces none of its own.
      receivedMessages: [
        {
          jsonrpc: "2.0",
          id: 2,
          result: {
            resultType: "complete",
            taskId: "task-1",
            status: "completed",
            createdAt: "2026-07-27T00:00:00Z",
            lastUpdatedAt: "2026-07-27T00:00:01Z",
            ttlMs: 60_000,
            pollIntervalMs: 1,
            result: { content: [{ type: "text", text: "done" }] },
          },
        },
      ],
    });

    expect(result.checks).toHaveLength(MCP_TASKS_CHECK_IDS.length);
    expect(statusMap(result)).toEqual({
      "tasks-result-type-discipline": "passed",
      "tasks-undeclared-creation-refused": "passed",
      "tasks-undeclared-capability-rejected": "passed",
      "tasks-ttl-shape": "passed",
      "tasks-inline-result": "passed",
      "tasks-mcp-name-routing": "passed",
      // The scenario depth added by the conformance-gap program, all scored
      // since `mcp-tasks@2026-11-01.2`. The update-ack skip is correct: this
      // task completes without ever asking for input, so there is no
      // `tasks/update` acknowledgement to grade.
      "tasks-invalid-task-id-rejected": "passed",
      "tasks-status-payload-shape": "passed",
      "tasks-cancel-ack-shape": "passed",
      "tasks-ttl-integer-shape": "passed",
      "tasks-undeclared-capability-names-requirements": "passed",
      "tasks-update-ack-shape": "skipped",
      // Scored since mcp-tasks@2026-12-13.1. The task completes without
      // asking for input, so the input checks have nothing to grade. The fake logs no frames of
      // its own, so the tasks/get sent right after creation shows no answer,
      // and it opens no listen stream.
      "tasks-created-task-readable": "skipped",
      "tasks-get-status-valid": "passed",
      "tasks-input-request-key-not-reused": "skipped",
      "tasks-input-request-key-one-request": "skipped",
      "tasks-input-request-keys-unique": "skipped",
      "tasks-input-requests-complete": "skipped",
      "tasks-listen-no-progress-or-log": "skipped",
      "tasks-partial-update-keeps-unanswered": "skipped",
      // Pending since mcp-tasks@2026-12-18.1 (ruling CQT-185-B). It asks about
      // an id no server issued, so the task this fake created is not involved:
      // the fake answers every undeclared request with -32021.
      "tasks-undeclared-unknown-task-rejected": "passed",
    });
    // The two checks this fake cannot feed could not run, and both are
    // scored, so the run is incomplete. Nothing failed.
    expect(
      result.checks
        .filter((c) => c.skipReason === "could-not-run")
        .map((c) => c.id)
    ).toEqual([
      "tasks-created-task-readable",
      "tasks-listen-no-progress-or-log",
    ]);
    expect(result.outcome).toBe("incomplete");
    expect(result.passed).toBe(false);
    expect(result.discovery).toMatchObject({
      wire: "extension",
      protocolVersion: "2026-07-28",
      createdTaskId: "task-1",
    });
  });

  it("fails when a completed extension task omits its inline result", async () => {
    const manager = extensionManager({
      getTaskExt: async () => ({
        taskId: "task-1",
        status: "completed",
        ttlMs: null,
        pollIntervalMs: 1,
      }),
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job", pollTimeoutMs: 500 },
    });

    expect(result.passed).toBe(false);
    expect(statusMap(result)["tasks-inline-result"]).toBe("failed");
    expect(
      result.checks.find((c) => c.id === "tasks-inline-result")?.error?.message
    ).toContain("INLINE");
  });

  it("fails when an undeclared tools/call is turned into a task", async () => {
    // tasks.md:61 — a server must not return CreateTaskResult to a client
    // that did not declare the capability ON THAT REQUEST.
    const manager = extensionManager({
      executeTool: async () => ({ resultType: "task", taskId: "task-1" }),
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job", pollTimeoutMs: 500 },
    });

    expect(statusMap(result)["tasks-undeclared-creation-refused"]).toBe(
      "failed"
    );
    expect(result.passed).toBe(false);
  });

  it("grades the retried undeclared call even when tools/list replied first", async () => {
    const task = { resultType: "task", taskId: "retried-task" };
    const manager = extensionManager({
      executeTool: async () => {
        const log = (direction: string, message: unknown) =>
          activeRpcLogger?.({ direction, message, serverId: "srv" });
        log("send", { method: "tools/call", id: 1 });
        log("receive", { id: 1, error: { code: -32000, message: "retry" } });
        log("send", { method: "tools/list", id: 2 });
        log("receive", {
          id: 2,
          result: { resultType: "complete", tools: [] },
        });
        log("send", { method: "tools/call", id: 3 });
        log("receive", { id: 3, result: task });
        return {
          content: [],
          _meta: { "io.mcpjam/tasks/create-task-result": task },
        };
      },
    });
    const result = await runAgainst(manager, {
      config: {
        toolName: "long_job",
        checkIds: ["tasks-undeclared-creation-refused"],
      },
    });
    expect(statusMap(result)["tasks-undeclared-creation-refused"]).toBe(
      "failed"
    );
  });

  it("fails when an undeclared tools/call smuggles a task through the manager's _meta stash", async () => {
    // Without `allowTaskResult` the manager never returns a `CreateTaskResult`
    // at the top level: the transport wrapper rewrites it into a plain
    // `CallToolResult` and parks the payload under
    // `_meta["io.mcpjam/tasks/create-task-result"]`. A detector reading only
    // `result.taskId` sees an ordinary result from EVERY server and passes
    // against the exact violation it exists to catch.
    const manager = extensionManager({
      executeTool: async (
        _serverId: string,
        _toolName: string,
        _args: unknown,
        options?: { allowTaskResult?: boolean }
      ) =>
        options?.allowTaskResult
          ? { resultType: "task", taskId: "task-1" }
          : {
              content: [],
              _meta: {
                "io.mcpjam/tasks/create-task-result": {
                  resultType: "task",
                  taskId: "smuggled-1",
                  status: "working",
                },
              },
            },
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job", pollTimeoutMs: 500 },
    });

    const check = result.checks.find(
      (c) => c.id === "tasks-undeclared-creation-refused"
    );
    expect(check?.status).toBe("failed");
    expect(check?.details).toMatchObject({ taskId: "smuggled-1" });
    expect(result.passed).toBe(false);
  });

  it("fails, rather than passing, when the undeclared creation probe cannot execute", async () => {
    // Any exception used to become `taskCreated: false`, which the check
    // counted as a PASS — so a timeout or a dead connection scored as
    // conformance. A thrown error with NO numeric code means no JSON-RPC
    // response exists, so nothing about the server was observed.
    const manager = extensionManager({
      executeTool: async (
        _serverId: string,
        _toolName: string,
        _args: unknown,
        options?: { allowTaskResult?: boolean }
      ) => {
        if (options?.allowTaskResult)
          return { resultType: "task", taskId: "task-1" };
        throw new Error("Connection closed");
      },
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job", pollTimeoutMs: 500 },
    });

    const check = result.checks.find(
      (c) => c.id === "tasks-undeclared-creation-refused"
    );
    expect(check?.status).toBe("failed");
    expect(check?.error?.message).toContain("no JSON-RPC response");
    expect(check?.error?.message).toContain("Connection closed");
    expect(result.passed).toBe(false);
  });

  it("fails an undeclared creation refused with a code other than -32021", async () => {
    const manager = extensionManager({
      executeTool: async (
        _serverId: string,
        _toolName: string,
        _args: unknown,
        options?: { allowTaskResult?: boolean }
      ) => {
        if (options?.allowTaskResult)
          return { resultType: "task", taskId: "task-1" };
        throw Object.assign(new Error("nope"), { code: -32602 });
      },
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job", pollTimeoutMs: 500 },
    });

    const check = result.checks.find(
      (c) => c.id === "tasks-undeclared-creation-refused"
    );
    // No task reached a non-declaring client (tasks.md:61), but a refusal
    // must use -32021 (tasks.md:63).
    expect(check?.status).toBe("failed");
    expect(check?.error?.message).toContain("-32602");
    expect(check?.details).toMatchObject({ undeclaredCreationCode: -32602 });
  });

  it("fails a -32003 refusal and names it the pre-final draft code", async () => {
    const manager = extensionManager({
      executeTool: async (
        _serverId: string,
        _toolName: string,
        _args: unknown,
        options?: { allowTaskResult?: boolean }
      ) => {
        if (options?.allowTaskResult)
          return { resultType: "task", taskId: "task-1" };
        throw Object.assign(new Error("nope"), { code: -32003 });
      },
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job", pollTimeoutMs: 500 },
    });

    const check = result.checks.find(
      (c) => c.id === "tasks-undeclared-creation-refused"
    );
    // The message has to say the code is stale rather than merely unexpected.
    expect(check?.status).toBe("failed");
    expect(check?.error?.message).toContain("corrected to -32021");
  });

  it("cannot run when the declared call fails with the same code", async () => {
    // A tool that rejects its arguments either way says nothing about the
    // missing capability, so the -32021 rule is not put to the server.
    const manager = extensionManager({
      executeTool: async () => {
        throw Object.assign(new Error("bad args"), { code: -32602 });
      },
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job", pollTimeoutMs: 500 },
    });

    const check = result.checks.find(
      (c) => c.id === "tasks-undeclared-creation-refused"
    );
    expect([check?.status, check?.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(check?.error?.message).toContain("even with the tasks extension");
  });

  it("fails a -32021 creation refusal that does not name the extension", async () => {
    const manager = extensionManager({
      executeTool: async (
        _serverId: string,
        _toolName: string,
        _args: unknown,
        options?: { allowTaskResult?: boolean }
      ) => {
        if (options?.allowTaskResult)
          return { resultType: "task", taskId: "task-1" };
        throw Object.assign(new Error("nope"), {
          code: -32021,
          data: { requiredCapabilities: { elicitation: {} } },
        });
      },
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job", pollTimeoutMs: 500 },
    });

    const check = result.checks.find(
      (c) => c.id === "tasks-undeclared-creation-refused"
    );
    // tasks.md:63 — the -32021 must indicate the required extension.
    expect(check?.status).toBe("failed");
    expect(check?.error?.message).toContain("does not name");
  });

  it("passes a -32021 creation refusal that names the extension", async () => {
    const manager = extensionManager({
      executeTool: async (
        _serverId: string,
        _toolName: string,
        _args: unknown,
        options?: { allowTaskResult?: boolean }
      ) => {
        if (options?.allowTaskResult)
          return { resultType: "task", taskId: "task-1" };
        throw missingCapabilityError();
      },
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job", pollTimeoutMs: 500 },
    });

    const check = result.checks.find(
      (c) => c.id === "tasks-undeclared-creation-refused"
    );
    expect([check?.status, check?.warnings]).toEqual(["passed", undefined]);
  });

  it("passes a server advertising the extension on 2025-11-25, with no warning", async () => {
    const manager = extensionManager({
      getNegotiatedProtocolVersion: () => "2025-11-25",
      getServerCapabilities: () => ({
        tools: {},
        tasks: { requests: { tools: { call: true } } },
        extensions: { [EXT_ID]: {} },
      }),
      getTasksSupport: () => ({
        wire: "legacy",
        toolCalls: true,
        list: false,
        cancel: true,
        update: false,
        inlineResult: false,
      }),
      // On 2025-11-25 a tool needs `taskSupport` to be called as a task
      // (tasks.mdx:115), so the probe tool declares it.
      listTools: async () => ({
        tools: [
          {
            name: "long_job",
            inputSchema: {},
            execution: { taskSupport: "optional" },
          },
        ],
      }),
      executeTool: async () => ({
        task: { taskId: "task-1", status: "working", ttl: 60_000 },
      }),
      getTask: async () => ({
        taskId: "task-1",
        status: "completed",
        ttl: 60_000,
      }),
      getTaskResult: async () => ({ content: [] }),
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job", pollTimeoutMs: 500 },
    });

    // Listing the extension on 2025-11-25 is not judged: nothing forbids it,
    // and SEP-2663 only forbids USING it there. The run stays on the legacy
    // wire and no check warns about the listing.
    expect(result.discovery.wire).toBe("legacy");
    expect(result.checks.filter((c) => c.warnings?.length)).toEqual([]);
    expect(statusMap(result)["tasks-inline-result"]).toBe("passed");
    // Extension-only checks do not apply to the legacy wire.
    expect(statusMap(result)["tasks-undeclared-capability-rejected"]).toBe(
      "skipped"
    );
    expect(statusMap(result)["tasks-undeclared-creation-refused"]).toBe(
      "skipped"
    );
    expect(statusMap(result)["tasks-mcp-name-routing"]).toBe("skipped");
  });

  it("auto-selects the probe tool on the legacy wire, where taskSupport survives", async () => {
    // The legacy wire is the one era where `execution.taskSupport` reaches the
    // client, so a run with NO toolName must still exercise the task checks.
    const manager = extensionManager({
      getNegotiatedProtocolVersion: () => "2025-11-25",
      getServerCapabilities: () => ({
        tools: {},
        tasks: { requests: { tools: { call: true } } },
      }),
      getTasksSupport: () => ({
        wire: "legacy",
        toolCalls: true,
        list: false,
        cancel: true,
        update: false,
        inlineResult: false,
      }),
      listTools: async () => ({
        tools: [
          { name: "plain", inputSchema: {} },
          {
            name: "long_job",
            inputSchema: {},
            execution: { taskSupport: "required" },
          },
        ],
      }),
      executeTool: async () => ({
        task: { taskId: "task-1", status: "working", ttl: 60_000 },
      }),
    });

    const result = await runAgainst(manager, {
      config: { pollTimeoutMs: 500 },
    });

    expect(result.discovery.probedTool).toBe("long_job");
    expect(result.outcome).toBe("passed");
    expect(result.passed).toBe(true);
    expect(statusMap(result)["tasks-result-type-discipline"]).toBe("passed");
    expect(statusMap(result)["tasks-ttl-shape"]).toBe("passed");
    expect(statusMap(result)["tasks-inline-result"]).toBe("passed");
  });

  it("leaves checks out of the verdict when the extension wire has no probe tool to select", async () => {
    // No toolName, and the 2026 ToolSchema strips `execution.taskSupport`, so
    // nothing can be auto-selected. Those checks never run; they need a setup
    // input, so they are reported as such and do not hold the verdict back.
    const result = await runAgainst(extensionManager(), {
      config: { pollTimeoutMs: 500 },
    });

    expect(result.outcome).toBe("passed");
    expect(result.passed).toBe(true);
    expect(result.checks.some((c) => c.status === "failed")).toBe(false);
    expect(
      result.checks.filter(
        (c) => c.status === "skipped" && c.skipReason === "could-not-run"
      )
      // Nineteen, not six: the gap-program checks and the eight checks
      // scored since `mcp-tasks@2026-12-13.1` also need a created task, and
      // report the same honest gap.
    ).toHaveLength(19);
    expect(result.incompleteReason).toBeUndefined();
    const guidance = result.checks
      .filter(isMissingInputCheck)
      .map((c) => c.error?.message ?? "")
      .join(" ");
    expect(guidance).toContain("--tool-name");
    expect(guidance).toContain("long_job");
    expect(result.checks.filter(isMissingInputCheck)).toHaveLength(19);
    expect(scoreFromTasksResult(result)).toMatchObject({
      score: 100,
      outcome: "passed",
      failed: 0,
    });
  });

  it("shows a call that fails on args its schema rejects as a setup gap", async () => {
    const invalid = Object.assign(
      new Error("Invalid params: city is required"),
      { code: -32602 }
    );
    const manager = extensionManager({
      listTools: async () => ({
        tools: [
          {
            name: "long_job",
            inputSchema: {
              type: "object",
              properties: { city: { type: "string" } },
              required: ["city"],
            },
          },
        ],
      }),
      executeTool: async () => {
        throw invalid;
      },
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job", toolArguments: {}, pollTimeoutMs: 500 },
    });

    for (const id of ["tasks-result-type-discipline", "tasks-ttl-shape"]) {
      const check = result.checks.find((c) => c.id === id)!;
      expect(isMissingInputCheck(check), id).toBe(true);
      expect(missingInputMessage(check), id).toMatch(
        /^Your arguments for "long_job" don't match its input schema/
      );
    }
    expect(scoreFromTasksResult(result)).toMatchObject({ failed: 0 });
  });

  it("reports a 401 on the task call as a login gap, not bad arguments", async () => {
    const manager = extensionManager({
      listTools: async () => ({
        tools: [
          {
            name: "long_job",
            inputSchema: { type: "object", required: ["city"] },
          },
        ],
      }),
      executeTool: async () => {
        throw Object.assign(new Error("Unauthorized"), { status: 401 });
      },
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job", toolArguments: {}, pollTimeoutMs: 500 },
    });

    // A 401 is the login to fix: "Not run" at no cost, never bad arguments,
    // and never a failure of the result-type check.
    for (const id of ["tasks-result-type-discipline", "tasks-ttl-shape"]) {
      const check = result.checks.find((c) => c.id === id)!;
      expect(check.skipReason, id).toBe("could-not-run");
      expect(missingInputForCheck(check), id).toBe("login");
    }
  });

  it("tells a recorded 401 challenge from a 403 on the task call", async () => {
    const withChallenge = (source: string) =>
      extensionManager({
        executeTool: async () => {
          throw Object.assign(new Error("Unauthorized"), {
            name: "UnauthorizedError",
            authChallenge: { source, facets: { challengeHeader: "bearer" } },
          });
        },
      });

    const unauthorized = await runAgainst(withChallenge("http_401"), {
      config: { toolName: "long_job", pollTimeoutMs: 500 },
    });
    const ttl401 = unauthorized.checks.find((c) => c.id === "tasks-ttl-shape")!;
    expect(missingInputForCheck(ttl401)).toBe("login");

    const forbidden = await runAgainst(
      withChallenge("http_403_insufficient_scope"),
      { config: { toolName: "long_job", pollTimeoutMs: 500 } }
    );
    const ttl403 = forbidden.checks.find((c) => c.id === "tasks-ttl-shape")!;
    expect(missingInputForCheck(ttl403)).toBeUndefined();
  });

  it("keeps a failing call on args that fit as the server's to answer for", async () => {
    const broken = Object.assign(new Error("Internal error"), { code: -32603 });
    const manager = extensionManager({
      executeTool: async () => {
        throw broken;
      },
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job", pollTimeoutMs: 500 },
    });

    expect(statusMap(result)["tasks-result-type-discipline"]).toBe("failed");
    const ttl = result.checks.find((c) => c.id === "tasks-ttl-shape")!;
    expect(ttl.skipReason).toBe("could-not-run");
    expect(isMissingInputCheck(ttl)).toBe(false);
    expect(ttl.error?.message).toContain('calling "long_job" failed');
  });

  it("keeps a tool error on args that fit as the server's to answer for", async () => {
    const manager = extensionManager({
      executeTool: async () => ({
        resultType: "complete",
        isError: true,
        content: [{ type: "text", text: "upstream down" }],
      }),
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job", pollTimeoutMs: 500 },
    });

    const ttl = result.checks.find((c) => c.id === "tasks-ttl-shape")!;
    expect(isMissingInputCheck(ttl)).toBe(false);
    expect(ttl.error?.message).toContain("returned a tool error");
  });

  it("shows an unlisted probe tool as a setup gap, at no cost", async () => {
    const result = await runAgainst(extensionManager(), {
      config: { toolName: "nope", pollTimeoutMs: 500 },
    });

    // Naming a tool the server does not list is the caller's setup to fix:
    // every tool check is "Not run" and costs nothing.
    const unlisted = result.checks.filter(isMissingInputCheck);
    expect(unlisted.length).toBeGreaterThan(0);
    expect(unlisted[0]!.error?.message).toContain('"nope"');
    expect(unlisted[0]!.error?.message).toContain(
      "is not listed by this server"
    );
    expect(missingInputMessage(unlisted[0]!)).toBe(
      'This server doesn\'t list the tool "nope", so there was no task to check. Select a listed tool in setup, then run again.'
    );
    expect(scoreFromTasksResult(result)).toMatchObject({ failed: 0 });
  });

  it("reports INCOMPLETE when the probed tool never produced a task", async () => {
    const manager = extensionManager({
      executeTool: async () => ({
        resultType: "complete",
        content: [{ type: "text", text: "sync" }],
      }),
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job", pollTimeoutMs: 500 },
    });

    // Result-type discipline DID run (a normal result is conformant). The
    // lifecycle checks did not, but the server may decline a task: picking a
    // tool that makes one is setup, so they are "Not run" at no cost.
    expect(statusMap(result)["tasks-result-type-discipline"]).toBe("passed");
    expect(statusMap(result)["tasks-ttl-shape"]).toBe("skipped");
    const ttl = result.checks.find((c) => c.id === "tasks-ttl-shape")!;
    expect(isMissingInputCheck(ttl)).toBe(true);
    expect(ttl.error?.message).toContain(
      '"long_job" returned a normal result instead of a task'
    );
    expect(ttl.error?.message).toContain("--tool-name");
    // The app swaps the CLI flags for setup copy.
    expect(missingInputMessage(ttl)).toBe(
      '"long_job" did not create a task, so there was nothing to check. Select a tool that creates a task in setup, or change its arguments so it does, then run again.'
    );
    expect(noTaskCreatedMessage(ttl)).toBe(missingInputMessage(ttl));
    expect(scoreFromTasksResult(result)).toMatchObject({ failed: 0 });
  });

  it("names a failed tool call instead of calling it a normal result", async () => {
    const manager = extensionManager({
      executeTool: async () => {
        throw new Error("tool blew up");
      },
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job", pollTimeoutMs: 500 },
    });

    const ttl = result.checks.find((c) => c.id === "tasks-ttl-shape")!;
    expect(ttl.skipReason).toBe("could-not-run");
    expect(ttl.error?.message).toContain(
      'calling "long_job" failed, so there was no task to check: tool blew up'
    );
    // The app keeps the real error instead of the setup advice.
    expect(noTaskCreatedMessage(ttl)).toBeUndefined();
  });

  it("skips the task checks when the connection has no tasks wire", async () => {
    const manager = extensionManager({
      getNegotiatedProtocolVersion: () => "2025-06-18",
      getServerCapabilities: () => ({ tools: {} }),
      getTasksSupport: () => ({
        wire: "none",
        toolCalls: false,
        list: false,
        cancel: false,
        update: false,
        inlineResult: false,
      }),
      executeTool: async () => {
        throw new Error("must not call a tool on the none wire");
      },
    });

    const result = await runAgainst(manager);

    expect(result.passed).toBe(true);
    expect(result.outcome).toBe("passed");
    expect(statusMap(result)["tasks-result-type-discipline"]).toBe("skipped");
    expect(statusMap(result)["tasks-ttl-shape"]).toBe("skipped");
    // Inapplicable, not unexercised: there is no tasks behavior to establish.
    expect(
      result.checks
        .filter((c) => c.status === "skipped")
        .every((c) => c.skipReason === "not-applicable")
    ).toBe(true);
  });

  it("does not call a tool as a task when a 2025-11-25 server leaves out tasks.requests.tools.call", async () => {
    // `tasks.cancel` alone puts the connection on the legacy wire, and the
    // tool itself says `required`, but 2025-11-25 tasks.mdx:113 forbids the
    // task call regardless of the tool's own `taskSupport`.
    let toolCalls = 0;
    const manager = extensionManager({
      getNegotiatedProtocolVersion: () => "2025-11-25",
      getServerCapabilities: () => ({ tools: {}, tasks: { cancel: {} } }),
      getTasksSupport: () => ({
        wire: "legacy",
        toolCalls: false,
        list: false,
        cancel: true,
        update: false,
        inlineResult: false,
      }),
      listTools: async () => ({
        tools: [
          {
            name: "long_job",
            inputSchema: {},
            execution: { taskSupport: "required" },
          },
        ],
      }),
      executeTool: async () => {
        toolCalls += 1;
        throw new Error("must not call a tool as a task");
      },
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job" },
    });

    expect(toolCalls).toBe(0);
    expect(result.passed).toBe(true);
    for (const id of [
      "tasks-result-type-discipline",
      "tasks-ttl-shape",
      "tasks-inline-result",
    ]) {
      const entry = result.checks.find((c) => c.id === id)!;
      expect(entry.status).toBe("skipped");
      expect(entry.skipReason).toBe("not-applicable");
      expect(entry.error?.message).toContain("tasks.requests.tools.call");
    }
  });

  it("does not call a named tool as a task when it has no taskSupport", async () => {
    // 2025-11-25 tasks.mdx:115: a tool with no `taskSupport` MUST NOT be
    // called as a task, even when the server accepts task tool calls.
    let toolCalls = 0;
    const manager = extensionManager({
      getNegotiatedProtocolVersion: () => "2025-11-25",
      getServerCapabilities: () => ({
        tools: {},
        tasks: { requests: { tools: { call: {} } } },
      }),
      getTasksSupport: () => ({
        wire: "legacy",
        toolCalls: true,
        list: false,
        cancel: false,
        update: false,
        inlineResult: false,
      }),
      listTools: async () => ({
        tools: [
          { name: "hello", inputSchema: {} },
          {
            name: "hello-task",
            inputSchema: {},
            execution: { taskSupport: "optional" },
          },
        ],
      }),
      executeTool: async () => {
        toolCalls += 1;
        throw new Error("must not call hello as a task");
      },
    });

    const result = await runAgainst(manager, { config: { toolName: "hello" } });

    expect(toolCalls).toBe(0);
    for (const id of [
      "tasks-result-type-discipline",
      "tasks-ttl-shape",
      "tasks-inline-result",
    ]) {
      const entry = result.checks.find((c) => c.id === id)!;
      expect(entry.status).toBe("skipped");
      expect(entry.skipReason).toBe("could-not-run");
      expect(missingInputMessage(entry)).toBe(
        '"hello" has no taskSupport, so it can\'t run as a task. Select a tool that can in setup (hello-task), then run again.'
      );
    }
  });

  it("does not send the unknown-id mutations when their advice was not picked", async () => {
    const mutatedIds: string[] = [];
    const manager = extensionManager({
      updateTask: async (_serverId: string, taskId: string) => {
        mutatedIds.push(taskId);
        throw rpcErrorValue(-32602, "unknown task");
      },
      cancelTaskExt: async (_serverId: string, taskId: string) => {
        mutatedIds.push(taskId);
        throw rpcErrorValue(-32602, "unknown task");
      },
    });
    const config = {
      toolName: "long_job",
      pollTimeoutMs: 1000,
      checkIds: ["tasks-invalid-task-id-rejected"],
    };

    const unpicked = await runAgainst(manager, {
      config: { ...config, readinessIds: [] },
    });
    expect(statusMap(unpicked)["tasks-invalid-task-id-rejected"]).toBe(
      "passed"
    );
    expect(mutatedIds).toEqual([]);
    // Not asked, so neither warned about nor claimed as met.
    expect(unpicked.passedAdvice).toBeUndefined();

    const picked = await runAgainst(manager, {
      config: {
        ...config,
        readinessIds: ["tasks-readiness-unknown-task-id-mutations"],
      },
    });
    expect(mutatedIds).toHaveLength(2);
    // Both mutations answered -32602, so the advice is met.
    expect(picked.readiness).toBeUndefined();
    expect(picked.passedAdvice).toEqual([
      {
        id: "tasks-readiness-unknown-task-id-mutations",
        title: "Unknown Task Id On Update And Cancel",
        specStrength: "SHOULD",
      },
    ]);
  });

  it("claims no unknown-id pass when one mutation never got an answer", async () => {
    const manager = extensionManager({
      updateTask: async () => {
        throw rpcErrorValue(-32602, "unknown task");
      },
      cancelTaskExt: async () => {
        // No JSON-RPC code: the call failed locally, so cancel judged nothing.
        throw new Error("socket hang up");
      },
    });

    const result = await runAgainst(manager, {
      config: {
        toolName: "long_job",
        pollTimeoutMs: 1000,
        checkIds: ["tasks-invalid-task-id-rejected"],
        readinessIds: ["tasks-readiness-unknown-task-id-mutations"],
      },
    });

    expect(result.readiness).toBeUndefined();
    expect(result.passedAdvice).toBeUndefined();
  });

  it("reports a connection failure as a failed run", async () => {
    vi.spyOn(operations, "withEphemeralClient").mockRejectedValue(
      new Error("connect refused") as never
    );

    const result = await new MCPTasksConformanceTest({
      url: "https://example.test/mcp",
    } as never).run();

    expect(result.passed).toBe(false);
    expect(result.checks[0].error?.message).toContain("connect refused");
    // A failed run is still a run, and its report still has to say which
    // questions were asked. Without this the profile stamp was dropped on
    // exactly the path where a reader is most likely to be comparing reports.
    expect(result.profile).toMatchObject({
      profileId: "mcp-tasks",
      profileVersion: expect.any(String),
      manifestDigest: expect.any(String),
    });
  });
});

/**
 * ext-tasks tasks.md:797-799 — servers MUST answer -32021 for a non-declaring
 * client on tasks/get, tasks/update, tasks/cancel, and on task notifications
 * requested through subscriptions/listen. Unconditional: anything else fails.
 */
describe("undeclared task requests (-32021)", () => {
  const runProbe = (perMethod: Record<string, () => unknown>) =>
    runAgainst(
      extensionManager({ getManagedClient: undeclaredSeam(perMethod) }),
      {
        config: { toolName: "long_job", pollTimeoutMs: 500 },
      }
    );

  it("passes when every undeclared request is rejected with -32021", async () => {
    const result = await runProbe({});

    expect(statusMap(result)["tasks-undeclared-capability-rejected"]).toBe(
      "passed"
    );
    const check = undeclaredCheck(result);
    expect(check?.warnings ?? []).toEqual([]);
    // The conformant rejection also NAMES the capability, which the sibling
    // check grades; it rides along on the same probe rather than costing a
    // second undeclared round.
    const rejected = {
      outcome: "rejected",
      code: -32021,
      reachedWire: true,
      requiredCapabilities: REQUIRED_CAPABILITIES,
    };
    expect(check?.details?.probes).toEqual([
      { method: "tasks/get", ...rejected },
      { method: "tasks/update", ...rejected },
      { method: "subscriptions/listen", ...rejected },
      { method: "tasks/cancel", ...rejected },
    ]);
  });

  it("fails a -32021 whose requiredCapabilities does not name the extension", async () => {
    // The core spec: the error's `data.requiredCapabilities` "lists the
    // missing capabilities" (a MUST). The missing one is the tasks extension.
    const result = await runProbe({
      "tasks/get": () => {
        throw Object.assign(new Error("missing capability"), {
          code: -32021,
          data: { requiredCapabilities: { elicitation: {} } },
        });
      },
    });

    const check = result.checks.find(
      (c) => c.id === "tasks-undeclared-capability-names-requirements"
    );
    expect(check?.status).toBe("failed");
    expect(check?.error?.message).toContain("does not name");
    expect(check?.details).toMatchObject({ unspecific: ["tasks/get"] });
  });

  for (const method of [
    "tasks/get",
    "tasks/update",
    "tasks/cancel",
    "subscriptions/listen",
  ]) {
    it(`fails when an undeclared ${method} is answered`, async () => {
      const result = await runProbe({ [method]: () => ({ taskId: "task-1" }) });

      expect(statusMap(result)["tasks-undeclared-capability-rejected"]).toBe(
        "failed"
      );
      expect(result.passed).toBe(false);
      const check = undeclaredCheck(result);
      expect(check?.error?.message).toContain(`${method} was answered`);
      expect(check?.details?.probes).toContainEqual({
        method,
        outcome: "answered",
        reachedWire: false,
      });
    });

    it(`fails when an undeclared ${method} is rejected with another code`, async () => {
      const result = await runProbe({ [method]: rpcError(-32602) });

      expect(statusMap(result)["tasks-undeclared-capability-rejected"]).toBe(
        "failed"
      );
      const check = undeclaredCheck(result);
      expect(check?.error?.message).toContain(
        `${method} was rejected with -32602`
      );
    });
  }

  it("tells a server still emitting -32003 which draft it is running", async () => {
    // -32003 is not just any wrong code: it is what the extension carried
    // before ext-tasks corrected it (c523f2c). Reporting it anonymously would
    // leave the operator to work out that their server predates the renumber.
    const result = await runProbe({ "tasks/get": rpcError(-32003) });

    expect(statusMap(result)["tasks-undeclared-capability-rejected"]).toBe(
      "failed"
    );
    const check = undeclaredCheck(result);
    expect(check?.error?.message).toContain("corrected to -32021");
    expect(check?.error?.message).toContain("pre-final draft");
  });

  it("names every offending method when several misbehave", async () => {
    const result = await runProbe({
      "tasks/update": () => ({}),
      "tasks/cancel": rpcError(-32601),
    });

    const check = undeclaredCheck(result);
    expect(check?.status).toBe("failed");
    expect(check?.error?.message).toContain("2 undeclared request(s)");
    expect(check?.error?.message).toContain("tasks/update was answered");
    expect(check?.error?.message).toContain("tasks/cancel was rejected with");
  });

  it("skips the subscriptions/listen sub-probe when the server lacks the method", async () => {
    // -32601 on a core method the extension only borrows: not probeable, so
    // it must not be judged. tasks/* still has to answer -32021.
    const result = await runProbe({
      "subscriptions/listen": rpcError(-32601, "Method not found"),
    });

    expect(statusMap(result)["tasks-undeclared-capability-rejected"]).toBe(
      "passed"
    );
    const check = undeclaredCheck(result);
    expect(check?.warnings?.[0]).toContain("subscriptions/listen");
    expect(check?.warnings?.[0]).toContain("not probed");
    expect(check?.details?.probes).toContainEqual(
      expect.objectContaining({
        method: "subscriptions/listen",
        outcome: "unsupported",
      })
    );
  });

  it("fails a probe the server received but never answered", async () => {
    const result = await runProbe({
      "subscriptions/listen": () => {
        // A stream the server held open past the probe deadline: upstream
        // raises an `SdkError` (STRING code, so no numeric `code` reaches the
        // runner), but the request DID go out.
        logSend("subscriptions/listen");
        throw new Error("stream stayed open");
      },
    });

    const check = undeclaredCheck(result);
    expect(check?.status).toBe("failed");
    expect(check?.error?.message).toContain("no JSON-RPC rejection");
    expect(check?.details?.probes).toContainEqual(
      expect.objectContaining({
        method: "subscriptions/listen",
        outcome: "no-response",
        reachedWire: true,
      })
    );
  });

  it("fails — and says so — when a probe never reaches the server at all", async () => {
    // The shape of the bug this seam was rewritten to kill: the request dies
    // locally (a missing result schema, upstream's outbound era gate), so the
    // -32021 requirement is never put to the server. It must never read as
    // conformance, and the failure must say the probe did not run.
    const result = await runProbe({
      "tasks/get": () => {
        throw new Error(
          "pass a result schema as the second argument to request()"
        );
      },
    });

    const check = undeclaredCheck(result);
    expect(check?.status).toBe("failed");
    expect(check?.error?.message).toContain(
      "tasks/get never reached the server"
    );
    expect(check?.error?.message).toContain("was NOT tested");
    expect(check?.details?.probes).toContainEqual(
      expect.objectContaining({
        method: "tasks/get",
        outcome: "probe-failed",
        reachedWire: false,
      })
    );
  });

  it("does not judge the -32601 escape hatch on tasks/* methods", async () => {
    // Only the listen sub-probe may be skipped: a server on the extension wire
    // declared the whole task method set, so -32601 there is a real failure.
    const result = await runProbe({ "tasks/get": rpcError(-32601) });

    expect(statusMap(result)["tasks-undeclared-capability-rejected"]).toBe(
      "failed"
    );
  });

  it("skips the check when the connection exposes no raw request seam", async () => {
    const result = await runAgainst(
      extensionManager({ getManagedClient: () => ({}) }),
      { config: { toolName: "long_job", pollTimeoutMs: 500 } }
    );

    const check = undeclaredCheck(result);
    // Skipped, but as a GAP: the -32021 requirement was never put to the
    // server, so the run cannot report conformance.
    expect(check?.status).toBe("skipped");
    expect(check?.skipReason).toBe("could-not-run");
    expect(check?.error?.message).toContain("raw request seam");
    expect(result.outcome).toBe("incomplete");
    expect(result.passed).toBe(false);
  });

  it("keeps the undeclared probe sequence together in its own group", async () => {
    const order: string[] = [];
    const base = extensionManager();
    const declaredGet = base.getTaskExt as (
      serverId: string,
      taskId: string
    ) => Promise<unknown>;
    const manager = extensionManager({
      getTaskExt: async (serverId: string, taskId: string) => {
        order.push("declared:tasks/get");
        return declaredGet(serverId, taskId);
      },
      getManagedClient: () => ({
        requestWithSchema: async (payload: { method: string }) => {
          order.push(`undeclared:${payload.method}`);
          throw Object.assign(new Error("missing capability"), {
            code: -32021,
          });
        },
      }),
    });

    const result = await runAgainst(manager, {
      config: { toolName: "long_job", pollTimeoutMs: 500 },
    });

    // Every declared read (polling + the Mcp-Name routing probe) happens
    // first; the undeclared probes trail, cancel last of all. The three that
    // follow belong to `tasks-undeclared-unknown-task-rejected`: an unknown
    // id, no listen probe.
    expect(order.filter((entry) => entry.startsWith("undeclared:"))).toEqual([
      "undeclared:tasks/get",
      "undeclared:tasks/update",
      "undeclared:subscriptions/listen",
      "undeclared:tasks/cancel",
      "undeclared:tasks/get",
      "undeclared:tasks/update",
      "undeclared:tasks/cancel",
    ]);
    const declaredReads = order.filter((entry) =>
      entry.startsWith("declared:")
    );
    expect(declaredReads.length).toBeGreaterThan(0);
    expect(order.indexOf("undeclared:tasks/update")).toBeGreaterThan(
      order.indexOf("declared:tasks/get")
    );
    expect(statusMap(result)["tasks-inline-result"]).toBe("passed");
    expect(statusMap(result)["tasks-mcp-name-routing"]).toBe("passed");
  });
});

it("propagates caller cancellation instead of reporting a connection failure", async () => {
  const controller = new AbortController();
  const reason = new Error("run deadline reached");
  controller.abort(reason);
  vi.spyOn(operations, "withEphemeralClient").mockRejectedValueOnce(reason);
  await expect(
    new MCPTasksConformanceTest({
      url: "https://example.test/mcp",
      signal: controller.signal,
    }).run()
  ).rejects.toBe(reason);
});
