/**
 * The scenario depth added by the conformance-gap program, driven end to end
 * against the extension fixture over a real socket.
 *
 * Each check is asserted in BOTH directions — a conformant fixture passes, and
 * a fixture breaking exactly one rule fails and names it — for the same reason
 * `runner-fixture.integration.test.ts` gives: a check that has only ever been
 * seen pass is a check nobody has proven can fail.
 */

import { afterEach, describe, expect, it } from "vitest";
import { MCPTasksConformanceTest } from "../../src/tasks-conformance/index.js";
import type {
  MCPTasksCheckId,
  MCPTasksCheckResult,
  MCPTasksConformanceResult,
} from "../../src/tasks-conformance/index.js";
import {
  DEFAULT_INPUT_REQUEST_KEY,
  EXTENSION_PROTOCOL_VERSION,
  TASK_TOOL_NAME,
  defaultTaskPhases,
  failedTaskPhases,
  serveExtensionTasksFixture,
  taskTool,
  type ExtensionTasksFixtureOptions,
  type ServedExtensionTasksFixture,
  type TaskPhase,
} from "../support/extension-tasks-fixture.js";

const opened: ServedExtensionTasksFixture[] = [];

afterEach(async () => {
  for (const fixture of opened.splice(0)) {
    await fixture.close().catch(() => {});
  }
});

/** Completes on the second poll without ever asking for input. */
function quickPhases(): TaskPhase[] {
  return [
    { status: "working", ttlMs: 60_000, pollIntervalMs: 5 },
    {
      status: "completed",
      ttlMs: 30_000,
      result: { content: [{ type: "text", text: "done" }], isError: false },
    },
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
  opened.push(fixture);
  return fixture;
}

async function run(
  fixture: ServedExtensionTasksFixture,
  checkIds: MCPTasksCheckId[],
  overrides: Record<string, unknown> = {}
): Promise<MCPTasksConformanceResult> {
  return await new MCPTasksConformanceTest({
    url: fixture.url,
    mcpProtocolVersion: EXTENSION_PROTOCOL_VERSION,
    timeout: 10_000,
    toolName: TASK_TOOL_NAME,
    pollTimeoutMs: 5_000,
    checkIds,
    ...overrides,
  } as never).run();
}

function check(
  result: MCPTasksConformanceResult,
  id: MCPTasksCheckId
): MCPTasksCheckResult {
  const found = result.checks.find((entry) => entry.id === id);
  if (!found) throw new Error(`check ${id} was not produced`);
  return found;
}

describe("tasks-invalid-task-id-rejected", () => {
  const ID: MCPTasksCheckId = "tasks-invalid-task-id-rejected";

  it("passes a server that answers -32602 for an id it never issued", async () => {
    const entry = check(await run(await serve(quickPhases()), [ID]), ID);
    expect([entry.status, entry.error?.message]).toEqual(["passed", undefined]);
  });

  it("fails a server that fabricates a task for an unknown id", async () => {
    const fixture = await serve(quickPhases(), {
      misbehave: { answerUnknownTaskId: true },
    });
    const entry = check(await run(fixture, [ID]), ID);
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain("answered instead of rejected");
  });

  it("only ADVISES when the mutating methods use another code", async () => {
    // tasks.md:795 makes -32602 a MUST for `tasks/get` and a SHOULD for
    // `tasks/update` and `tasks/cancel`, so the same wrong answer must not
    // fail on the two where the spec only recommends it.
    const fixture = await serve(quickPhases(), {
      unknownTaskCodeForMutations: -32603,
    });
    const result = await run(fixture, [ID]);
    const entry = check(result, ID);
    expect(entry.status).toBe("passed");
    expect(entry.warnings).toBeUndefined();
    const advice = result.readiness?.find(
      (warning) => warning.id === "tasks-readiness-unknown-task-id-mutations"
    );
    expect(advice).toMatchObject({
      specStrength: "SHOULD",
      informational: true,
    });
    expect(advice?.message).toContain("tasks/update");
    expect(advice?.title).toBe("Unknown Task Id On Update And Cancel");
  });

  it("leaves out advice the caller did not pick", async () => {
    const fixture = await serve(quickPhases(), {
      unknownTaskCodeForMutations: -32603,
    });
    const result = await run(fixture, [ID], { readinessIds: [] });
    expect(check(result, ID).status).toBe("passed");
    expect(result.readiness).toBeUndefined();
  });

  it("runs even when no task could be created", async () => {
    // It probes a FABRICATED id, so it establishes a real requirement on a run
    // that could not provoke a task at all — where every other lifecycle check
    // can only report a gap.
    const fixture = await serve(quickPhases());
    const entry = check(await run(fixture, [ID], { toolName: undefined }), ID);
    expect(entry.status).toBe("passed");
  });
});

describe("tasks-status-payload-shape", () => {
  const ID: MCPTasksCheckId = "tasks-status-payload-shape";

  it("passes a completed task that carries its result", async () => {
    const entry = check(await run(await serve(quickPhases()), [ID]), ID);
    expect([entry.status, entry.error?.message]).toEqual(["passed", undefined]);
  });

  // Tasks extension tasks.md:338: "The `resultType` field MUST be set to
  // "complete"" on the tasks/get result (catalog T10.F4).
  it.each(["task", "bogus"])(
    'fails a tasks/get result whose resultType is "%s" (T10.F4)',
    async (resultType) => {
      const entry = check(
        await run(
          await serve(quickPhases(), {
            misbehave: { getResultType: resultType },
          }),
          [ID]
        ),
        ID
      );
      expect(entry.status).toBe("failed");
      expect(entry.error?.message).toContain(
        `a tasks/get result must carry resultType "complete"; got ${JSON.stringify(resultType)}`
      );
    }
  );

  it("fails a tasks/get result with no resultType", async () => {
    const entry = check(
      await run(await serve(quickPhases(), { emitTaskResultType: false }), [
        ID,
      ]),
      ID
    );
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain(
      'missing the required resultType "complete"'
    );
  });

  it("fails a completed task with no result field", async () => {
    const phases = quickPhases();
    phases[1] = { ...phases[1]!, omit: ["result"] };
    const entry = check(await run(await serve(phases), [ID]), ID);
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain("`result`");
  });

  it("grades a frame the DECODED task never even reported", async () => {
    // Two properties at once, and the second is the stronger one.
    //
    // (1) Every observed payload is graded, not just the state the task ended
    //     in — `inspectedPayloads` is 3 here.
    // (2) The violating frame is one the client never surfaced AT ALL: without
    //     `inputRequests` the decoder cannot resolve the `input_required`
    //     variant and refuses the frame, so polling stops there and the
    //     update-ack check beside this one could not run. A check reading the
    //     decoded task would therefore see nothing wrong; the wire is the only
    //     witness.
    const result = await run(
      await serve([
        { status: "working", ttlMs: 60_000, pollIntervalMs: 5 },
        { status: "input_required", polls: 1, omit: ["inputRequests"] },
        {
          status: "completed",
          ttlMs: 30_000,
          result: { content: [{ type: "text", text: "done" }], isError: false },
        },
      ]),
      [ID, "tasks-update-ack-shape"],
      {
        inputResponses: {
          [DEFAULT_INPUT_REQUEST_KEY]: {
            result: { action: "accept", content: { name: "Ada" } },
          },
        },
      }
    );

    const entry = check(result, ID);
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain("input_required");
    expect(entry.error?.message).toContain("`inputRequests`");
    expect(Number(entry.details?.inspectedPayloads)).toBeGreaterThan(1);

    // The decoded view never saw the state the raw frame was rejected for.
    const ack = check(result, "tasks-update-ack-shape");
    expect(ack.skipReason).toBe("could-not-run");
    expect(ack.error?.message).toContain(
      "is not a valid io.modelcontextprotocol/tasks payload"
    );
  });

  it("reports a repeated bad snapshot once, not once per poll", async () => {
    // The fixture re-sends its `input_required` snapshot on every poll while
    // the gate is open. One finding, not N copies of it.
    const phases = defaultTaskPhases();
    const gateIndex = phases.findIndex(
      (phase) => phase.status === "input_required"
    );
    phases[gateIndex] = { ...phases[gateIndex]!, omit: ["inputRequests"] };

    const entry = check(await run(await serve(phases), [ID]), ID);
    expect(entry.status).toBe("failed");
    const occurrences = (entry.error?.message.match(/`inputRequests`/g) ?? [])
      .length;
    expect(occurrences).toBe(1);
    expect(Number(entry.details?.inspectedPayloads)).toBeGreaterThan(1);
  });

  it("fails a failed task with no error field, which the client itself rejects", async () => {
    // The reason this check reads RAW frames. The SDK's payload schema refuses
    // a `failed` task carrying no `error`, so the decoded task never reaches a
    // check at all — reading it would score this server green on exactly the
    // state the check exists to catch.
    const phases = failedTaskPhases();
    phases[phases.length - 1] = {
      ...phases[phases.length - 1]!,
      omit: ["error"],
    };
    const entry = check(await run(await serve(phases), [ID]), ID);
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain("`error`");
  });

  it("advises, as a SHOULD, when a failed task carries no statusMessage", async () => {
    // tasks.md:835 — the response "SHOULD include a `statusMessage`".
    const phases = failedTaskPhases();
    phases[phases.length - 1] = {
      ...phases[phases.length - 1]!,
      statusMessage: undefined,
    };
    const result = await run(await serve(phases), [ID]);
    const entry = check(result, ID);
    expect(entry.status).toBe("passed");
    expect(entry.warnings).toBeUndefined();
    expect(result.readiness).toEqual([
      expect.objectContaining({
        id: "tasks-readiness-failed-status-message",
        specStrength: "SHOULD",
        informational: true,
      }),
    ]);
    expect(result.uncheckedAdvice).toBeUndefined();
  });

  // A `null` never reaches this path end to end: the client's task schema
  // rejects it first. The helper's own test covers it.
  it("advises, not passes, when a failed task's statusMessage is blank", async () => {
    const phases = failedTaskPhases();
    phases[phases.length - 1] = {
      ...phases[phases.length - 1]!,
      statusMessage: "  ",
    };
    const result = await run(await serve(phases), [ID]);
    expect(result.passedAdvice).toBeUndefined();
    expect(result.readiness).toEqual([
      expect.objectContaining({ id: "tasks-readiness-failed-status-message" }),
    ]);
  });

  it("says the failed-task advice was not checked when the task did not fail", async () => {
    const result = await run(await serve(quickPhases()), [ID]);
    expect(result.readiness).toBeUndefined();
    expect(result.passedAdvice).toBeUndefined();
    expect(result.uncheckedAdvice).toEqual([
      {
        id: "tasks-readiness-failed-status-message",
        title: "Failed Task Status Message",
        reason:
          "Not checked: the task didn't fail, so there was no failure reason to look at.",
      },
    ]);
  });

  it("lists the advice as met when a failed task carries a statusMessage", async () => {
    const result = await run(await serve(failedTaskPhases()), [ID]);
    expect(result.readiness).toBeUndefined();
    expect(result.uncheckedAdvice).toBeUndefined();
    expect(result.passedAdvice).toEqual([
      {
        id: "tasks-readiness-failed-status-message",
        title: "Failed Task Status Message",
        specStrength: "SHOULD",
      },
    ]);
  });

  it("leaves out the not-checked line when the advice was not picked", async () => {
    const result = await run(await serve(quickPhases()), [ID], {
      readinessIds: ["tasks-readiness-unknown-task-id-mutations"],
    });
    expect(result.uncheckedAdvice).toBeUndefined();
  });
});

describe("tasks-cancel-ack-shape", () => {
  const ID: MCPTasksCheckId = "tasks-cancel-ack-shape";

  it("passes an empty acknowledgement", async () => {
    const entry = check(await run(await serve(quickPhases()), [ID]), ID);
    expect([entry.status, entry.error?.message]).toEqual(["passed", undefined]);
  });

  it("does not require the task to become cancelled", async () => {
    // The spec is explicit that cancellation is eventually consistent and the
    // status "MAY remain working … and MAY ultimately reach a terminal status
    // other than cancelled". A check demanding `cancelled` would fail servers
    // for behavior the extension permits, so this pins that it does not.
    const fixture = await serve(quickPhases());
    const result = await run(fixture, [ID]);
    expect(check(result, ID).status).toBe("passed");
    // The fixture saw the cancel and the task still ended non-`cancelled`,
    // which is exactly the state the spec permits and the check must accept.
    const task = fixture.tasks()[0];
    expect(task?.cancelRequested).toBe(true);
  });
});

describe("tasks-ttl-integer-shape", () => {
  const ID: MCPTasksCheckId = "tasks-ttl-integer-shape";

  it("passes integer milliseconds", async () => {
    const entry = check(await run(await serve(quickPhases()), [ID]), ID);
    expect([entry.status, entry.error?.message]).toEqual(["passed", undefined]);
  });

  it("fails a fractional ttlMs", async () => {
    const phases = quickPhases();
    phases[1] = { ...phases[1]!, ttlMs: 1500.5 };
    const entry = check(await run(await serve(phases), [ID]), ID);
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain("not an integer");
  });

  it("fails a fractional pollIntervalMs on a mid-run poll even when the final task is clean", async () => {
    const phases: TaskPhase[] = [
      { status: "working", ttlMs: 60_000, pollIntervalMs: 5 },
      { status: "working", pollIntervalMs: 2.5 },
      {
        status: "completed",
        pollIntervalMs: 5,
        result: { content: [{ type: "text", text: "done" }], isError: false },
      },
    ];
    const entry = check(await run(await serve(phases), [ID]), ID);
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain(
      "tasks/get working: pollIntervalMs is 2.5, which is not an integer"
    );
  });

  it("still judges the raw payloads when no tasks/get answer could be decoded", async () => {
    const phases = quickPhases();
    phases[0] = { ...phases[0]!, ttlMs: 1500.5 };
    const entry = check(
      await run(
        await serve(phases, { misbehave: { getResultType: "bogus" } }),
        [ID]
      ),
      ID
    );
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain(
      "tools/call: ttlMs is 1500.5, which is not an integer"
    );
  });

  it("still judges the creation payload when the client cannot decode it as a task", async () => {
    const phases = quickPhases();
    phases[0] = { ...phases[0]!, ttlMs: 1500.5 };
    const entry = check(
      await run(
        await serve(phases, { misbehave: { omitCreateResultType: true } }),
        [ID]
      ),
      ID
    );
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain(
      "tools/call: ttlMs is 1500.5, which is not an integer"
    );
  });

  it("does not treat an ordinary tool result that carries a taskId as a task", async () => {
    const fixture = await serve(quickPhases(), {
      tools: {
        [TASK_TOOL_NAME]: {
          mode: "sync",
          result: {
            content: [{ type: "text", text: "plain" }],
            taskId: "not-a-task",
            ttlMs: 1500.5,
          },
        },
      },
    });
    const entry = check(await run(fixture, [ID]), ID);
    expect(entry.status).toBe("skipped");
  });

  it("grades a discriminated creation result even when it carries extra content", async () => {
    const phases = quickPhases();
    phases[0] = {
      ...phases[0]!,
      ttlMs: 1500.5,
      extra: { content: [{ type: "text", text: "extra" }] },
    };
    const entry = check(await run(await serve(phases), [ID]), ID);
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain(
      "tools/call: ttlMs is 1500.5, which is not an integer"
    );
  });

  it("fails a ttlMs sent as a string, which is not an integer either", async () => {
    // The extension schema types `ttlMs` as integer or null: "60000" is
    // neither, even though it spells a whole number.
    const phases = quickPhases();
    phases[1] = { ...phases[1]!, extra: { ttlMs: "60000" } };
    const entry = check(await run(await serve(phases), [ID]), ID);
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain(
      'ttlMs is "60000", a string, which is not an integer'
    );
  });

  it("fails a pollIntervalMs sent as a string", async () => {
    const phases = quickPhases();
    phases[1] = { ...phases[1]!, extra: { pollIntervalMs: "5" } };
    const entry = check(await run(await serve(phases), [ID]), ID);
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain(
      'pollIntervalMs is "5", a string, which is not an integer'
    );
  });

  it("fails an explicit null pollIntervalMs", async () => {
    const phases = quickPhases();
    phases[1] = { ...phases[1]!, extra: { pollIntervalMs: null } };
    const entry = check(await run(await serve(phases), [ID]), ID);
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain("pollIntervalMs is null");
  });

  it("fails a whole number beyond the schema's safe-integer range", async () => {
    const phases = quickPhases();
    phases[1] = { ...phases[1]!, ttlMs: Number.MAX_SAFE_INTEGER + 1 };
    const entry = check(await run(await serve(phases), [ID]), ID);
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain(
      "outside the schema's integer range"
    );
  });

  it("passes a negative ttlMs, which the extension never forbids", async () => {
    const phases = quickPhases();
    phases[1] = { ...phases[1]!, ttlMs: -1 };
    const entry = check(await run(await serve(phases), [ID]), ID);
    expect([entry.status, entry.warnings]).toEqual(["passed", undefined]);
  });

  it("leaves an unlimited (null) TTL alone", async () => {
    const phases = quickPhases();
    phases[1] = { ...phases[1]!, ttlMs: null };
    const entry = check(await run(await serve(phases), [ID]), ID);
    expect([entry.status, entry.warnings]).toEqual(["passed", undefined]);
  });
});

describe("tasks-update-ack-shape", () => {
  const ID: MCPTasksCheckId = "tasks-update-ack-shape";
  const RESPONSES = {
    [DEFAULT_INPUT_REQUEST_KEY]: {
      result: { action: "accept", content: { name: "Ada" } },
    },
  };

  it("answers only matching keys and grades the resulting terminal payload without T12", async () => {
    const phases = defaultTaskPhases();
    const gate = phases.find((phase) => phase.status === "input_required")!;
    gate.extra = { inputRequests: gate.inputRequests, ttlMs: 1.5 };
    gate.polls = 16;
    const fixture = await serve(phases);
    const result = await run(
      fixture,
      ["tasks-inline-result", "tasks-ttl-integer-shape"],
      {
        inputResponses: { ...RESPONSES, other: { action: "cancel" } },
      }
    );
    expect(check(result, "tasks-inline-result").status).toBe("passed");
    expect(check(result, "tasks-ttl-integer-shape").status).toBe("failed");
    const updates = fixture.received.filter((r) => r.method === "tasks/update");
    expect(updates.map((r) => r.params?.inputResponses)).toEqual([RESPONSES]);
    expect(result.checks.some((entry) => entry.id === ID)).toBe(false);
  });

  it("reports the answered key at timeout without sending it twice", async () => {
    const gate = defaultTaskPhases().find(
      (phase) => phase.status === "input_required"
    )!;
    const fixture = await serve([
      { ...gate, extra: { inputRequests: gate.inputRequests } },
    ]);
    const id = "tasks-inline-result";
    const entry = check(
      await run(fixture, [id], {
        inputResponses: RESPONSES,
        pollTimeoutMs: 1000,
      }),
      id
    );
    expect(entry.skipReason).toBe("could-not-run");
    expect(entry.error?.message).toContain("already answered");
    expect(entry.error?.message).toContain(DEFAULT_INPUT_REQUEST_KEY);
    expect(entry.error?.message).not.toContain("--poll-timeout");
    expect(
      fixture.received.filter((r) => r.method === "tasks/update")
    ).toHaveLength(1);
    expect(entry.error?.message).toContain("polling deadline");
  });

  it("stops without sending an unrelated answer", async () => {
    const fixture = await serve(defaultTaskPhases());
    const result = await run(fixture, ["tasks-inline-result", ID], {
      inputResponses: { unrelated: { action: "cancel" } },
    });
    expect(check(result, "tasks-inline-result").skipReason).toBe(
      "could-not-run"
    );
    expect(check(result, ID).skipReason).toBe("could-not-run");
    expect(fixture.received.some((r) => r.method === "tasks/update")).toBe(
      false
    );
  });

  it("passes an empty acknowledgement", async () => {
    const fixture = await serve(defaultTaskPhases());
    const result = await run(fixture, [ID], { inputResponses: RESPONSES });
    const entry = check(result, ID);
    expect([entry.status, entry.error?.message]).toEqual(["passed", undefined]);
    // The wire is the witness: a `tasks/update` really left the process.
    expect(
      fixture.received.filter((request) => request.method === "tasks/update")
    ).not.toHaveLength(0);
  });

  it("does not require the task to finish after the update", async () => {
    // The extension lets an answered task go back to `working` or ask for more
    // input, and sets no deadline. A task still running when polling gives up
    // is behavior the spec permits, so the acknowledgement alone decides.
    const phases = defaultTaskPhases().filter(
      (phase) => phase.status !== "completed"
    );
    const entry = check(
      await run(await serve(phases), [ID], {
        inputResponses: RESPONSES,
        pollTimeoutMs: 300,
      }),
      ID
    );
    expect([entry.status, entry.error?.message]).toEqual(["passed", undefined]);
  });

  it("fails an acknowledgement that carries task state", async () => {
    const entry = check(
      await run(
        await serve(defaultTaskPhases(), {
          misbehave: { updateAckExtras: { status: "working" } },
        }),
        [ID],
        { inputResponses: RESPONSES }
      ),
      ID
    );
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain("empty result");
    expect(entry.error?.message).toContain("status");
  });

  it("fails a success response whose result is not an object", async () => {
    // The client rejects this locally, but it is the server's answer, not a
    // rejection, so it is graded rather than read as could not run.
    const entry = check(
      await run(
        await serve(defaultTaskPhases(), {
          misbehave: { updateAckOverride: "ok" },
        }),
        [ID],
        { inputResponses: RESPONSES }
      ),
      ID
    );
    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain("did not return a result object");
  });

  it("is not applicable, naming what it needs, when no responses are configured", async () => {
    // Answers are opt-in operator setup, not something the server owes.
    const fixture = await serve(defaultTaskPhases());
    const entry = check(await run(fixture, [ID]), ID);
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "not-applicable",
    ]);
    expect(entry.error?.message).toContain("inputResponses");
    expect(entry.error?.message).toContain(DEFAULT_INPUT_REQUEST_KEY);
  });

  it("does not burn the poll timeout on an unanswerable task", async () => {
    // Before this, an input-gated task polled to `pollTimeoutMs` to arrive at
    // the state it was already in, and every dependent check reported its gap
    // seconds later than it had to.
    //
    // Counted in REQUESTS, not wall-clock: the fixture parks on
    // `input_required` with `pollIntervalMs: 20`, so burning a 5s timeout is
    // ~250 `tasks/get` calls while stopping early is a handful. A count bound
    // states that gap exactly and cannot go red because CI was slow.
    const fixture = await serve(defaultTaskPhases());
    await run(fixture, [ID], { pollTimeoutMs: 5_000 });
    const polls = fixture.received.filter(
      (request) => request.method === "tasks/get"
    );
    expect(polls.length).toBeLessThanOrEqual(12);
  });

  it("is not applicable when the task never asks for input", async () => {
    const entry = check(await run(await serve(quickPhases()), [ID]), ID);
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "not-applicable",
    ]);
  });

  it("could not run, and is no skip, when the first read of the task fails", async () => {
    // A read that failed is not a task that never asked for input.
    const fixture = await serve(defaultTaskPhases(), {
      misbehave: { firstGetErrorCode: -32603 },
    });
    const entry = check(
      await run(fixture, [ID], { inputResponses: RESPONSES }),
      ID
    );
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(entry.error?.message).toContain("polling task");
    expect(entry.error?.message).not.toContain("never reported");
  });

  it("could not run when tasks/update is rejected", async () => {
    // The MUST is conditioned on success and the answers are the operator's,
    // so a rejection leaves nothing to grade rather than proving a defect.
    const fixture = await serve(defaultTaskPhases(), {
      rejectUpdateWithInvalidParams: true,
    });
    const entry = check(
      await run(fixture, [ID], { inputResponses: RESPONSES }),
      ID
    );
    expect([entry.status, entry.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(entry.error?.message).toContain("rejected");
  });
});

describe("tasks-undeclared-capability-names-requirements", () => {
  const ID: MCPTasksCheckId = "tasks-undeclared-capability-names-requirements";

  it("passes when the -32021 names the missing capability", async () => {
    const entry = check(await run(await serve(quickPhases()), [ID]), ID);
    expect([entry.status, entry.error?.message]).toEqual(["passed", undefined]);
  });

  it("is a separate obligation from the rejection itself", async () => {
    // A server can reject correctly and still say nothing about WHAT is
    // missing, which leaves the client unable to act on the error. Both checks
    // read one shared probe round, so this costs no extra traffic.
    const result = await run(await serve(quickPhases()), [
      "tasks-undeclared-capability-rejected",
      ID,
    ]);
    expect(
      result.checks.map((entry) => [entry.id, entry.status]).sort()
    ).toEqual([
      ["tasks-undeclared-capability-names-requirements", "passed"],
      ["tasks-undeclared-capability-rejected", "passed"],
    ]);
  });
});

describe("the mcp-tasks profile", () => {
  it("fails the verdict on a promoted check", async () => {
    // These checks landed pending, so a fixture that broke one was not called
    // non-conformant. Since v2026-11-01.2 the profile scores every tasks
    // check, so the same break now fails the run.
    const fixture = await serve(quickPhases(), {
      misbehave: { answerUnknownTaskId: true },
    });
    const result = await run(fixture, ["tasks-invalid-task-id-rejected"]);
    expect(check(result, "tasks-invalid-task-id-rejected").status).toBe(
      "failed"
    );
    expect(result.outcome).toBe("failed");
    expect(result.profile).toMatchObject({
      profileId: "mcp-tasks",
      pendingCheckIds: [],
    });
  });
});

describe("per-check task subjects", () => {
  it("uses different tools and arguments without mixing task observations", async () => {
    const fixture = await serve(quickPhases(), {
      tools: {
        success: taskTool(quickPhases()),
        failure: taskTool(failedTaskPhases()),
      },
    });
    const result = await run(
      fixture,
      ["tasks-inline-result", "tasks-status-payload-shape"],
      {
        toolName: "success",
        toolArguments: { duration: 1 },
        checkOverrides: {
          "tasks-status-payload-shape": {
            toolName: "failure",
            toolArguments: { reason: "test" },
          },
        },
      }
    );
    expect(result.checks.every((check) => check.status === "passed")).toBe(
      true
    );
    const completed = check(result, "tasks-inline-result");
    const failed = check(result, "tasks-status-payload-shape");
    expect(completed.details?.toolName).toBe("success");
    expect(failed.details?.toolName).toBe("failure");
    expect(failed.details?.observedStatuses).toContain("failed");
    expect(completed.details?.taskId).not.toBe(failed.details?.taskId);
    expect(
      fixture.received
        .filter((r) => r.method === "tools/call")
        .map((r) => r.params?.arguments)
    ).toEqual([{ duration: 1 }, { reason: "test" }]);
    expect(result.discovery.probedTool).toBeUndefined();
  });
  it("reuses a task for compatible reads and cancels a separate task before polling it", async () => {
    const fixture = await serve(quickPhases());
    const result = await run(fixture, [
      "tasks-inline-result",
      "tasks-ttl-shape",
      "tasks-cancel-ack-shape",
    ]);
    const read = check(result, "tasks-inline-result").details?.taskId;
    const cancel = check(result, "tasks-cancel-ack-shape").details?.taskId;
    expect(check(result, "tasks-ttl-shape").details?.taskId).toBe(read);
    expect(cancel).not.toBe(read);
    expect(fixture.tasks()).toHaveLength(2);
    expect(
      fixture.received
        .filter((r) => r.params?.taskId === cancel)
        .map((r) => r.method)
    ).toEqual(["tasks/cancel"]);
  });
  it("makes no tool calls for task-free checks, even with a suite default", async () => {
    const fixture = await serve(quickPhases());
    await run(fixture, ["tasks-invalid-task-id-rejected"]);
    expect(
      fixture.received.filter((r) => r.method === "tools/call")
    ).toHaveLength(0);
  });
  it("sends update answers only to its own task and keeps the observed task independent", async () => {
    const fixture = await serve(quickPhases(), {
      tools: {
        success: taskTool(quickPhases()),
        input: taskTool(defaultTaskPhases()),
      },
    });
    const result = await run(
      fixture,
      ["tasks-inline-result", "tasks-update-ack-shape"],
      {
        toolName: "success",
        checkOverrides: {
          "tasks-update-ack-shape": {
            toolName: "input",
            inputResponses: {
              [DEFAULT_INPUT_REQUEST_KEY]: {
                action: "accept",
                content: { name: "Ada" },
              },
            },
          },
        },
      }
    );
    expect(result.checks.every((check) => check.status === "passed")).toBe(
      true
    );
    const updates = fixture.received.filter((r) => r.method === "tasks/update");
    expect(updates).toHaveLength(1);
    const id = updates[0]?.params?.taskId;
    expect(id).toBeTruthy();
    expect(
      fixture.received
        .filter((r) => r.method === "tasks/update")
        .map((r) => r.params?.taskId)
    ).toEqual([id]);
    expect(check(result, "tasks-inline-result").details?.taskId).not.toBe(id);
  });
});

describe("a normal result that carries a taskId (catalog T3.P5, T4.P2)", () => {
  // tasks.md (2026-07-28) "Polymorphic Results": the discriminator is
  // `resultType`, and only "task" marks a CreateTaskResult. A result with
  // resultType "complete" is the request's standard result, whatever other
  // members it carries.
  const ORDINARY_WITH_TASK_ID = {
    content: [{ type: "text", text: "plain" }],
    taskId: "not-a-task",
  };

  it("passes tasks-result-type-discipline when the declared call answers one", async () => {
    const fixture = await serve(quickPhases(), {
      tools: {
        [TASK_TOOL_NAME]: { mode: "sync", result: ORDINARY_WITH_TASK_ID },
      },
    });
    const entry = check(
      await run(fixture, ["tasks-result-type-discipline"]),
      "tasks-result-type-discipline"
    );

    expect(entry.status).toBe("passed");
    expect(entry.details).toMatchObject({
      outcome: "non-task result (server declined the task)",
    });
  });

  it("passes tasks-undeclared-creation-refused when the undeclared call answers one", async () => {
    const fixture = await serve(quickPhases(), {
      tools: {
        [TASK_TOOL_NAME]: taskTool(quickPhases(), {
          result: ORDINARY_WITH_TASK_ID,
        }),
      },
    });
    const entry = check(
      await run(fixture, ["tasks-undeclared-creation-refused"]),
      "tasks-undeclared-creation-refused"
    );

    expect(entry.status).toBe("passed");
    // The undeclared call made none; the one task is T4's declared call,
    // which shows the tool does make a task when asked (catalog T4.W1).
    expect(fixture.tasks()).toHaveLength(1);
  });

  it("still fails a task payload labelled complete: it is not a valid tool result", async () => {
    // Not a flat task any more (it says "complete"), but with no content it
    // is not a CallToolResult either, and the client cannot read it.
    const fixture = await serve(quickPhases(), {
      misbehave: { createResultType: "complete" },
    });
    const entry = check(
      await run(fixture, ["tasks-result-type-discipline"]),
      "tasks-result-type-discipline"
    );

    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toMatch(/^task-eligible tools\/call failed: /);
  });

  it("still fails an undeclared call that gets a real CreateTaskResult", async () => {
    const fixture = await serve(quickPhases(), {
      misbehave: { createTaskForUndeclaredCall: true },
    });
    const entry = check(
      await run(fixture, ["tasks-undeclared-creation-refused"]),
      "tasks-undeclared-creation-refused"
    );

    expect(entry.status).toBe("failed");
  });
});

describe("-32021 must come with HTTP 400 (catalog T4.F3, T5.F3)", () => {
  // 2026-07-28 basic/index.mdx:388-393: a server that needs a capability the
  // client did not declare "MUST return a MissingRequiredClientCapabilityError
  // (-32021) ... On HTTP, the response status MUST be 400 Bad Request."
  const T4: MCPTasksCheckId = "tasks-undeclared-creation-refused";
  const T5: MCPTasksCheckId = "tasks-undeclared-capability-rejected";

  it("passes T5 when every undeclared task request gets -32021 on HTTP 400", async () => {
    const entry = check(await run(await serve(quickPhases()), [T5]), T5);

    expect(entry.status).toBe("passed");
    expect(JSON.stringify(entry.details)).toContain('"httpStatus":400');
  });

  it("fails T5 when -32021 comes on HTTP 200", async () => {
    const fixture = await serve(quickPhases(), {
      misbehave: { missingCapabilityStatus: 200 },
    });
    const entry = check(await run(fixture, [T5]), T5);

    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain(
      "tasks/get was rejected with -32021 on HTTP 200; on HTTP it must come with 400 Bad Request"
    );
  });

  it("passes T4 when the undeclared tools/call is refused with -32021 on HTTP 400", async () => {
    const fixture = await serve(quickPhases(), {
      misbehave: { refuseUndeclaredCall: true },
    });
    const entry = check(await run(fixture, [T4]), T4);

    expect(entry.status).toBe("passed");
    expect(entry.details).toMatchObject({ httpStatus: 400 });
  });

  it("names the status too when the T4 refusal is also missing the required extension", async () => {
    const fixture = await serve(quickPhases(), {
      misbehave: {
        refuseUndeclaredCall: true,
        missingCapabilityStatus: 200,
        missingCapabilityData: { requiredCapabilities: {} },
      },
    });
    const entry = check(await run(fixture, [T4]), T4);

    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain("does not name");
    expect(entry.error?.message).toContain(
      "It also came on HTTP 200; on HTTP it must come with 400 Bad Request"
    );
    expect(entry.details).toMatchObject({ httpStatus: 200 });
  });

  it("fails T4 when that refusal comes on HTTP 200", async () => {
    const fixture = await serve(quickPhases(), {
      misbehave: { refuseUndeclaredCall: true, missingCapabilityStatus: 200 },
    });
    const entry = check(await run(fixture, [T4]), T4);

    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain(
      "the undeclared tools/call was rejected with -32021 on HTTP 200; on HTTP it must come with 400 Bad Request"
    );
  });
});

describe("a malformed task the client refuses is still graded (catalog T6.F1, T10.F2)", () => {
  // The client refuses a CreateTaskResult whose status is outside the five or
  // whose ttlMs is not a number, so the run used to say "there was no task to
  // check". The wire names the task the server made; the payload checks
  // exist for exactly these frames.
  const T6: MCPTasksCheckId = "tasks-ttl-shape";
  const T10: MCPTasksCheckId = "tasks-status-payload-shape";

  it("fails T10 for a status outside the five (T10.F2)", async () => {
    const result = await run(
      await serve(quickPhases(), { misbehave: { status: "paused" } }),
      [T10]
    );
    const entry = check(result, T10);

    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain('got "paused"');
  });

  it("passes T6 on the raw frames when only the status is wrong", async () => {
    const entry = check(
      await run(
        await serve(quickPhases(), { misbehave: { status: "paused" } }),
        [T6]
      ),
      T6
    );

    expect(entry.status).toBe("passed");
  });

  it("fails T6 for a task with no ttlMs (T6.F1)", async () => {
    const result = await run(
      await serve(quickPhases(), { misbehave: { omitTaskFields: ["ttlMs"] } }),
      [T6]
    );
    const entry = check(result, T6);

    expect(entry.status).toBe("failed");
    expect(entry.error?.message).toContain("TTL shape violation");
    expect(JSON.stringify(entry.details)).toContain(
      "extension task ttlMs must be a number or null"
    );
  });
});

describe("tasks-mcp-name-routing when the client refuses the routed task", () => {
  it("passes: the server served tasks/get with the header, and the payload is another check's", async () => {
    const entry = check(
      await run(
        await serve(quickPhases(), { misbehave: { status: "paused" } }),
        ["tasks-mcp-name-routing"]
      ),
      "tasks-mcp-name-routing"
    );

    expect(entry.status).toBe("passed");
  });
});
