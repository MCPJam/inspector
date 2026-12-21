/**
 * `tasks-undeclared-unknown-task-rejected` (ruling CQT-185-B): what the check
 * does with each probe outcome, and what it sends. The answers themselves are
 * replayed against a real socket in `tests/verification`; this file covers what
 * the Lean model leaves out: a run on another wire, a connection with no raw
 * request seam, a request that never left or never got an answer, and the
 * message that says why.
 */

import { describe, expect, it } from "vitest";
import { MCPClientManager } from "../../src/mcp-client-manager/index.js";
import type { UndeclaredProbe } from "../../src/tasks-conformance/evidence.js";
import {
  undeclaredUnknownTaskRejected,
  type UnknownTaskCheckContext,
} from "../../src/tasks-conformance/undeclared-unknown-task-check.js";

const METHODS = ["tasks/get", "tasks/update", "tasks/cancel"] as const;

const rejected = (method: string, httpStatus?: number): UndeclaredProbe => ({
  method,
  outcome: "rejected",
  code: -32021,
  reachedWire: true,
  ...(httpStatus === undefined ? {} : { httpStatus }),
});

const wrongCode = (method: string, code: number): UndeclaredProbe => ({
  method,
  outcome: "wrong-code",
  code,
  reachedWire: true,
});

/** The probes of a conformant server: every method refused with -32021 on 400. */
const conformant = () => METHODS.map((method) => rejected(method, 400));

/** `conformant()` with one method answered differently. */
const except = (method: string, probe: UndeclaredProbe) =>
  conformant().map((entry) => (entry.method === method ? probe : entry));

interface ProbeCall {
  taskId: string;
  sent: unknown[];
  options: { listen?: boolean } | undefined;
}

function contextFor(
  probes: UndeclaredProbe[] | undefined,
  wire: UnknownTaskCheckContext["wire"] = "extension"
) {
  const calls: ProbeCall[] = [];
  const context: UnknownTaskCheckContext = {
    wire,
    manager: new MCPClientManager(),
    serverId: "srv",
    sent: [],
    operations: {
      probeUndeclaredTaskMethods: async (
        _manager,
        _id,
        taskId,
        sent,
        options
      ) => {
        calls.push({ taskId, sent, options });
        return probes;
      },
    },
  };
  return { context, calls };
}

const run = (probes: UndeclaredProbe[] | undefined) =>
  undeclaredUnknownTaskRejected(contextFor(probes).context);

describe("tasks-undeclared-unknown-task-rejected", () => {
  it("passes when all three are refused with -32021 on HTTP 400", async () => {
    const { context, calls } = contextFor(conformant());
    const check = await undeclaredUnknownTaskRejected(context);

    expect(check).toMatchObject({
      id: "tasks-undeclared-unknown-task-rejected",
      status: "passed",
      category: "lifecycle",
    });
    expect(check.error).toBeUndefined();
    expect(check.details).toEqual({
      probedTaskId: calls[0]?.taskId,
      probes: conformant(),
    });
  });

  it("asks for the three task methods alone, about an id the server never issued", async () => {
    const { context, calls } = contextFor(conformant());
    await undeclaredUnknownTaskRejected(context);

    // One probe round: no `subscriptions/listen`, and nothing sent for a live task.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.options).toEqual({ listen: false });
    // The same id shape `tasks-invalid-task-id-rejected` uses for an unknown task.
    expect(calls[0]?.taskId).toMatch(/^mcpjam-conformance-unknown-task-\d+$/);
    expect(calls[0]?.sent).toBe(context.sent);
  });

  it("does not judge a -32021 that came with no HTTP status (stdio)", async () => {
    const check = await run(METHODS.map((method) => rejected(method)));
    expect(check.status).toBe("passed");
  });

  it("passes tasks/get answered with -32602 and the other two refused with -32021", async () => {
    const check = await run(
      except("tasks/get", wrongCode("tasks/get", -32602))
    );
    expect(check.status).toBe("passed");
    expect(check.error).toBeUndefined();
  });

  it.each(["tasks/update", "tasks/cancel"])(
    "fails %s answered with -32602, and says why",
    async (method) => {
      const check = await run(except(method, wrongCode(method, -32602)));

      expect(check.status).toBe("failed");
      expect(check.error?.message).toContain(
        "1 undeclared request(s) for an unknown task were not refused as required"
      );
      expect(check.error?.message).toContain(
        `${method} was rejected with -32602`
      );
      expect(check.error?.message).toContain(
        "Only tasks/get may answer an undeclared request for an unknown task that way"
      );
      expect(check.error?.message).toContain(
        "the extension makes -32602 a SHOULD there and -32021 a MUST"
      );
    }
  );

  it.each(METHODS)(
    "fails %s refused with -32021 on a status other than 400",
    async (method) => {
      const check = await run(except(method, rejected(method, 200)));

      expect(check.status).toBe("failed");
      expect(check.error?.message).toContain(
        `${method} was rejected with -32021 on HTTP 200; on HTTP it must come with 400 Bad Request`
      );
    }
  );

  it.each(METHODS)("fails %s answered instead of refused", async (method) => {
    const check = await run(
      except(method, { method, outcome: "answered", reachedWire: true })
    );

    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      `${method} was answered instead of rejected`
    );
  });

  it.each(METHODS)("fails %s answered with any other code", async (method) => {
    const check = await run(except(method, wrongCode(method, -32603)));

    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      `${method} was rejected with -32603 rather than -32021`
    );
  });

  it("fails tasks/get answered -32601: a server on the extension wire implements it", async () => {
    const check = await run(
      except("tasks/get", wrongCode("tasks/get", -32601))
    );
    expect(check.status).toBe("failed");
  });

  it("tells a server still emitting -32003 which draft it is running", async () => {
    const check = await run(
      except("tasks/get", wrongCode("tasks/get", -32003))
    );

    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("pre-final draft");
  });

  it("fails a request the server received and never answered", async () => {
    const check = await run(
      except("tasks/cancel", {
        method: "tasks/cancel",
        outcome: "no-response",
        message: "timed out",
        reachedWire: true,
      })
    );

    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      "tasks/cancel produced no JSON-RPC rejection"
    );
  });

  it("fails, and says the requirement was not tested, when a request never left", async () => {
    const check = await run(
      except("tasks/update", {
        method: "tasks/update",
        outcome: "probe-failed",
        message: "pass a result schema",
        reachedWire: false,
      })
    );

    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      "tasks/update never reached the server"
    );
    expect(check.error?.message).toContain("was NOT tested");
  });

  it("names every offending method when several misbehave", async () => {
    const check = await run([
      rejected("tasks/get", 400),
      wrongCode("tasks/update", -32602),
      { method: "tasks/cancel", outcome: "answered", reachedWire: true },
    ]);

    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("2 undeclared request(s)");
    expect(check.error?.message).toContain(
      "tasks/update was rejected with -32602"
    );
    expect(check.error?.message).toContain("tasks/cancel was answered");
    expect(check.error?.message).not.toContain("tasks/get was");
    expect(check.details).toMatchObject({ probes: expect.any(Array) });
  });

  it.each(["legacy", "none"] as const)(
    "is not applicable on the %s wire, and sends nothing",
    async (wire) => {
      const { context, calls } = contextFor(conformant(), wire);
      const check = await undeclaredUnknownTaskRejected(context);

      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
        error: { message: "check applies to the extension wire only" },
      });
      expect(calls).toHaveLength(0);
    }
  );

  it("could not run when the connection has no raw request seam", async () => {
    const check = await run(undefined);

    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(check.error?.message).toContain("raw request seam");
  });
});
