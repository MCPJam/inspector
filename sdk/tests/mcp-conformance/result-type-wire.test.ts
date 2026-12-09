/**
 * "Every result MUST include a `resultType` field" (2026-07-28
 * basic/index.mdx), so checks 23 and S041 also grade the results the run's
 * other checks got off the wire: `prompts/get`, `resources/read`, `tasks/get`
 * and `tools/call`, not only the discovery and lists they ask for.
 */

import { describe, expect, it } from "vitest";
import {
  failedResult,
  notApplicableResult,
  passedResult,
} from "../../src/mcp-conformance/checks/helpers.js";
import { withRecordedResultTypes } from "../../src/mcp-conformance/checks/result-type.js";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";
import type { ObservedWireMessage } from "../../src/mcp-conformance/wire-observations.js";
import { createFixtureHandler } from "../support/dual-era-fixture.js";

const ID: MCPCheckId = "modern-result-type-known";
const PRESENT: MCPCheckId = "modern-result-type-present";
const VERSION = "2026-07-28";
const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

const meta = (id: MCPCheckId) => ({
  id,
  category: "protocol" as const,
  title: id,
  description: id,
});

/** Both checks as they leave the modern family: discovery and a list read. */
function ownVerdicts(tasksAdvertised = false): MCPCheckResult[] {
  const details = {
    resultTypes: { "server/discover": "complete", "tools/list": "complete" },
    tasksAdvertised,
  };
  return [
    passedResult(meta(PRESENT), 1, details),
    passedResult(meta(ID), 1, details),
  ];
}

function answer(
  requestMethod: string,
  result: Record<string, unknown>,
  extra: Partial<ObservedWireMessage> = {}
): ObservedWireMessage {
  return {
    message: { jsonrpc: "2.0", id: 1, result },
    requestMethod,
    id: 1,
    requestProtocolVersion: VERSION,
    origin: `POST ${requestMethod}`,
    ...extra,
  };
}

function grade(
  observations: ObservedWireMessage[],
  checks = ownVerdicts()
): { known: MCPCheckResult; present: MCPCheckResult } {
  const graded = withRecordedResultTypes(checks, observations, VERSION);
  return {
    known: graded.find((check) => check.id === ID)!,
    present: graded.find((check) => check.id === PRESENT)!,
  };
}

describe("checks 23 and S041 grade every result off the wire", () => {
  it.each(["prompts/get", "resources/read"])(
    "fails an unsupported value on %s, and check 23 passes it",
    (method) => {
      const { known, present } = grade([
        answer(method, { resultType: "partial" }),
      ]);
      expect(known.status).toBe("failed");
      expect(known.error?.message).toContain(
        `${method}: "partial" is not a value the server supports`
      );
      expect(known.details?.resultTypes).toMatchObject({ [method]: "partial" });
      expect(present.status).toBe("passed");
    }
  );

  it.each(["prompts/get", "resources/read"])(
    "fails check 23 on a %s result with no resultType, and S041 passes it",
    (method) => {
      const { known, present } = grade([answer(method, { messages: [] })]);
      expect(present.status).toBe("failed");
      expect(present.error?.message).toBe(
        `Modern results are missing the required wire member resultType: ${method}`
      );
      expect(known.status).toBe("passed");
    }
  );

  it("passes and lists core values on every method read", () => {
    const { known, present } = grade([
      answer("prompts/get", { resultType: "complete" }),
      answer("resources/read", { resultType: "complete" }),
      answer("tools/call", { resultType: "input_required" }),
    ]);
    expect([known.status, present.status]).toEqual(["passed", "passed"]);
    expect(known.details?.resultTypes).toEqual({
      "server/discover": "complete",
      "tools/list": "complete",
      "prompts/get": "complete",
      "resources/read": "complete",
      "tools/call": "input_required",
    });
  });

  it("names each method once with every value it read", () => {
    const { known } = grade([
      answer("resources/read", { resultType: "partial" }),
      answer("resources/read", { resultType: "partial" }),
      answer("resources/read", { resultType: "complete" }),
    ]);
    expect(known.error?.message).toBe(
      'Modern results carry a resultType outside the supported set: resources/read: "partial" is not a value the server supports'
    );
    expect(known.details?.resultTypes).toMatchObject({
      "resources/read": "partial, complete",
    });
  });

  it("adds to a failure the check found itself", () => {
    const details = {
      resultTypes: { "tools/list": "partial" },
      tasksAdvertised: false,
    };
    const { known } = grade(
      [answer("prompts/get", { resultType: "bogus" })],
      [
        failedResult(
          meta(ID),
          1,
          'Modern results carry a resultType outside the supported set: tools/list: "partial" is not a value the server supports',
          details
        ),
      ]
    );
    expect(known.error?.message).toContain('tools/list: "partial"');
    expect(known.error?.message).toContain('prompts/get: "bogus"');
  });

  it("turns S041's own not-applicable into a verdict when a wire result carries a value", () => {
    const details = {
      resultTypes: { "server/discover": undefined },
      tasksAdvertised: false,
    };
    const { known } = grade(
      [answer("resources/read", { resultType: "complete" })],
      [notApplicableResult(meta(ID), "No result carried a resultType", details)]
    );
    expect(known.status).toBe("passed");
  });

  it("ignores a result to a request sent at another protocol version", () => {
    const { known, present } = grade([
      answer("prompts/get", {}, { requestProtocolVersion: "2025-11-25" }),
      answer(
        "resources/read",
        { resultType: "bogus" },
        { requestProtocolVersion: undefined }
      ),
    ]);
    expect([known.status, present.status]).toEqual(["passed", "passed"]);
    expect(known.details?.resultTypes).not.toHaveProperty("prompts/get");
  });

  it("ignores an answer it cannot tie to its request, and errors", () => {
    const { known, present } = grade([
      answer("prompts/get", { resultType: "bogus" }, { unmatchedId: true }),
      {
        message: {
          jsonrpc: "2.0",
          id: 1,
          error: { code: -32602, message: "no" },
        },
        requestMethod: "resources/read",
        requestProtocolVersion: VERSION,
        origin: "POST resources/read",
      },
    ]);
    expect([known.status, present.status]).toEqual(["passed", "passed"]);
  });

  it("leaves a method the check probed itself to its own grade", () => {
    const { known } = grade([answer("tools/list", { resultType: "bogus" })]);
    expect(known.status).toBe("passed");
    expect(known.details?.resultTypes).toMatchObject({
      "tools/list": "complete",
    });
  });

  it("leaves a check that could not reach a verdict as it is", () => {
    const checks = [{ ...passedResult(meta(ID), 1, { resultTypes: {} }) }];
    const { known } = grade(
      [answer("prompts/get", { resultType: "bogus" })],
      checks
    );
    expect(known.status).toBe("passed");
  });
});

/**
 * A fixture `tools/call` answered with a task gets one `tasks/get` for it,
 * then a `tasks/cancel`, so the run leaves nothing working on the server.
 * Both answers are results too, so each must carry a supported `resultType`.
 */
describe("the task a fixture call started", () => {
  const OMIT = Symbol("omit");
  async function runWithTask(
    options: { get?: unknown; cancel?: unknown; getUnanswered?: boolean } = {}
  ) {
    const handler = createFixtureHandler();
    const sent: Array<{
      method: string;
      params: unknown;
      name: string | null;
    }> = [];
    const withResultType = (value: unknown) =>
      value === OMIT ? {} : { resultType: value ?? "complete" };
    const result = await new MCPConformanceTest({
      serverUrl: "http://localhost/mcp",
      protocolVersion: VERSION,
      checkIds: [ID, PRESENT],
      readinessIds: [],
      checkTimeout: 5_000,
      fixtures: {
        toolCalls: [{ toolName: "echo", arguments: { message: "hi" } }],
      },
      fetchFn: async (input, init) => {
        const request = new Request(input, init);
        const method = request.headers.get("Mcp-Method") ?? "";
        const body = await request
          .clone()
          .json()
          .catch(() => undefined);
        if (["tools/call", "tasks/get", "tasks/cancel"].includes(method)) {
          sent.push({
            method,
            params: body?.params,
            name: request.headers.get("Mcp-Name"),
          });
        }
        const task = {
          taskId: "task-1",
          createdAt: "2026-12-04T00:00:00Z",
          lastUpdatedAt: "2026-12-04T00:00:00Z",
          ttlMs: null,
        };
        const reply = (result: Record<string, unknown>) =>
          Response.json({ jsonrpc: "2.0", id: body.id, result });
        if (method === "tools/call") {
          return reply({ resultType: "task", status: "working", ...task });
        }
        if (method === "tasks/get") {
          if (options.getUnanswered) throw new TypeError("fetch failed");
          return reply({
            ...withResultType(options.get),
            status: "working",
            ...task,
          });
        }
        if (method === "tasks/cancel") {
          return reply(withResultType(options.cancel));
        }
        const response = await handler.fetch(request);
        if (method !== "server/discover") return response;
        const discovered = await response.json();
        discovered.result.capabilities.extensions = {
          ...discovered.result.capabilities.extensions,
          [TASKS_EXTENSION]: {},
        };
        return Response.json(discovered, { headers: response.headers });
      },
    }).run();
    const byId = (id: MCPCheckId) =>
      result.checks.find((check) => check.id === id)!;
    return { known: byId(ID), present: byId(PRESENT), sent };
  }

  it("reads the task once, then cancels it, both naming the task and declaring the extension", async () => {
    const { known, present, sent } = await runWithTask();
    expect(sent.map(({ method }) => method)).toEqual([
      "tools/call",
      "tasks/get",
      "tasks/cancel",
    ]);
    for (const request of sent.slice(1)) {
      expect(request.name).toBe("task-1");
      expect(request.params).toMatchObject({
        taskId: "task-1",
        _meta: {
          "io.modelcontextprotocol/clientCapabilities": {
            extensions: { [TASKS_EXTENSION]: {} },
          },
        },
      });
    }
    expect([known.status, present.status]).toEqual(["passed", "passed"]);
    expect(known.details?.resultTypes).toMatchObject({
      "tools/call": "task",
      "tasks/get": "complete",
      "tasks/cancel": "complete",
    });
  });

  it("still cancels the task when the tasks/get gets no answer", async () => {
    const { sent } = await runWithTask({ getUnanswered: true });
    expect(sent.map(({ method }) => method)).toEqual([
      "tools/call",
      "tasks/get",
      "tasks/cancel",
    ]);
  });

  it("fails S041 on a tasks/get result with an unsupported value", async () => {
    const { known, present } = await runWithTask({ get: "partial" });
    expect(known.status).toBe("failed");
    expect(known.error?.message).toContain('tasks/get: "partial"');
    expect(present.status).toBe("passed");
  });

  it.each(["tasks/get", "tasks/cancel"] as const)(
    "fails check 23 on a %s result with no resultType",
    async (method) => {
      const { known, present } = await runWithTask(
        method === "tasks/get" ? { get: OMIT } : { cancel: OMIT }
      );
      expect(present.status).toBe("failed");
      expect(present.error?.message).toBe(
        `Modern results are missing the required wire member resultType: ${method}`
      );
      expect(known.status).toBe("passed");
    }
  );
});
