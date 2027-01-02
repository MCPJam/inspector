/**
 * Saved answers on 2026-07-28, end to end over a real socket.
 *
 * A run that answers questions is a client that supports elicitation. So it
 * says so on every request (MUST, client/elicitation.mdx:51), and it answers
 * what the server then asks, at the `tools/call` itself as well as inside the
 * task (ext-tasks tasks.md:591).
 *
 * Most fixtures here follow the rule: they ask nothing of a client that did not
 * declare elicitation. A fixture that asks anyway hides the missing
 * declaration, which is how it went unnoticed.
 */

import { afterEach, describe, expect, it } from "vitest";
import {
  combineTaskSteps,
  MCP_TASKS_CHECK_IDS,
  MCPTasksConformanceTest,
  type MCPTasksCheckId,
  type MCPTasksConformanceResult,
} from "../../src/tasks-conformance/index.js";
import { toolCallAnswersFor } from "../../src/tasks-conformance/tool-call-answers.js";
import {
  CLIENT_CAPABILITIES_META_KEY,
  declaredElicitation,
  EXTENSION_PROTOCOL_VERSION,
  PARTIAL_INPUT_REQUESTS,
  serveExtensionTasksFixture,
  TASK_TOOL_NAME,
  TASKS_EXTENSION_ID,
  taskTool,
  type InputRound,
  type ServedExtensionTasksFixture,
  type TaskPhase,
  type ToolBehavior,
} from "../support/extension-tasks-fixture.js";
import {
  LEGACY_TASK_TOOL_NAME,
  serveLegacyTasksFixture,
} from "../support/legacy-tasks-fixture.js";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close().catch(() => {});
});

const FORM_ONLY = { form: {} };
const WITH_URL = { form: {}, url: {} };
const extensions = { [TASKS_EXTENSION_ID]: {} };

const NAME = { name: { action: "accept", content: { name: "Ada" } } };
const NAME_AND_CITY = {
  ...NAME,
  city: { action: "accept", content: { city: "Lima" } },
};

const asks = (key: "name" | "city", requestState: string): InputRound => ({
  inputRequests: { [key]: PARTIAL_INPUT_REQUESTS[key] },
  requestState,
});

const WORKING: TaskPhase = {
  status: "working",
  ttlMs: 60_000,
  pollIntervalMs: 5,
};
const COMPLETED: TaskPhase = {
  status: "completed",
  result: { content: [{ type: "text", text: "done" }], isError: false },
};
/** Asks for a name inside the task. */
const ASKS_NAME: TaskPhase[] = [
  WORKING,
  {
    status: "input_required",
    inputRequests: { name: PARTIAL_INPUT_REQUESTS.name },
    awaitInputKeys: ["name"],
  },
  COMPLETED,
];

/** A server that asks only when it may. */
async function serve(
  phases: TaskPhase[],
  tool: Partial<ToolBehavior> = {}
): Promise<ServedExtensionTasksFixture> {
  const fixture = await serveExtensionTasksFixture({
    tools: {
      [TASK_TOOL_NAME]: taskTool(phases, {
        asksOnlyWhenDeclared: true,
        ...tool,
      }),
    },
    taskListenStream: {},
  });
  closers.push(fixture.close);
  return fixture;
}

const suite = (
  fixture: { url: string },
  overrides: Record<string, unknown> = {}
) =>
  new MCPTasksConformanceTest({
    url: fixture.url,
    mcpProtocolVersion: EXTENSION_PROTOCOL_VERSION,
    timeout: 10_000,
    toolName: TASK_TOOL_NAME,
    pollTimeoutMs: 3_000,
    ...overrides,
  } as never);

const verdicts = (result: Pick<MCPTasksConformanceResult, "checks">) =>
  Object.fromEntries(result.checks.map((entry) => [entry.id, entry.status]));

const calls = (fixture: ServedExtensionTasksFixture, method: string) =>
  fixture.received.filter((request) => request.method === method);

/** What each request but the version probe declared, without repeats. */
const declared = (fixture: ServedExtensionTasksFixture) => [
  ...new Set(
    fixture.received
      .filter((request) => request.method !== "server/discover")
      .map((request) => JSON.stringify(declaredElicitation(request.params)))
  ),
];

describe("a run with saved answers declares elicitation (MUST, elicitation.mdx:51)", () => {
  it("gets every check graded by a server that asks only when it may", async () => {
    const fixture = await serve([
      WORKING,
      {
        status: "input_required",
        inputRequests: PARTIAL_INPUT_REQUESTS,
        polls: 2,
        awaitInputKeys: ["name", "city"],
      },
      COMPLETED,
    ]);

    const result = await suite(fixture, {
      inputResponses: NAME_AND_CITY,
      checkOverrides: {
        // This one answers only some of the questions.
        "tasks-partial-update-keeps-unanswered": {
          toolName: TASK_TOOL_NAME,
          inputResponses: NAME,
        },
      },
    }).run();

    expect(verdicts(result)).toEqual(
      Object.fromEntries(MCP_TASKS_CHECK_IDS.map((id) => [id, "passed"]))
    );
    const answers = calls(fixture, "tasks/update").filter(
      ({ params }) => Object.keys(params?.inputResponses ?? {}).length > 0
    );
    expect(answers.length).toBeGreaterThan(0);
    for (const { params } of answers)
      expect(declaredElicitation(params)).toEqual(FORM_ONLY);
  });

  it("declares it on every request, the version probe included", async () => {
    const fixture = await serve(ASKS_NAME);

    await suite(fixture, {
      checkIds: ["tasks-update-ack-shape"],
      clientCapabilities: { extensions },
      inputResponses: NAME,
    }).run();

    expect(fixture.received.map(({ method }) => method)).toEqual(
      expect.arrayContaining([
        "server/discover",
        "tools/list",
        "tools/call",
        "tasks/get",
        "tasks/update",
      ])
    );
    for (const { method, params } of fixture.received)
      expect([method, declaredElicitation(params)]).toEqual([
        method,
        FORM_ONLY,
      ]);
  });

  it.each([
    ["nothing", {}],
    [
      "an exact set without elicitation",
      { clientCapabilities: { extensions } },
    ],
    [
      "an exact set with URL mode",
      { clientCapabilities: { extensions, elicitation: WITH_URL } },
    ],
    [
      "an exact set of its own for this version",
      {
        clientCapabilities: { extensions },
        modernClientCapabilities: { extensions, elicitation: WITH_URL },
      },
    ],
    [
      "URL mode added for this version",
      { eraCapabilities: { modern: { elicitation: WITH_URL } } },
    ],
    ["URL mode added", { capabilities: { elicitation: WITH_URL } }],
    ["a client that answers no questions", { supportsMrtr: false }],
  ])(
    "declares form mode, the one it can answer, when the config says %s",
    async (_says, serverConfig) => {
      const fixture = await serve(ASKS_NAME, {
        beforeTask: asks("name", "s1"),
      });

      const result = await suite(fixture, {
        ...serverConfig,
        checkIds: ["tasks-update-ack-shape"],
        inputResponses: NAME,
      }).run();

      expect(declared(fixture)).toEqual([JSON.stringify(FORM_ONLY)]);
      expect(verdicts(result)).toEqual({ "tasks-update-ack-shape": "passed" });
    }
  );

  it("keeps the rest of an exact set of its own for this version", async () => {
    const fixture = await serve(ASKS_NAME);
    const own = { ...extensions, "example.test/this-version": {} };

    await suite(fixture, {
      clientCapabilities: { extensions },
      modernClientCapabilities: { extensions: own, elicitation: WITH_URL },
      checkIds: ["tasks-update-ack-shape"],
      inputResponses: NAME,
    }).run();

    for (const method of ["tools/call", "tasks/get", "tasks/update"])
      expect(calls(fixture, method)[0].params).toMatchObject({
        _meta: {
          [CLIENT_CAPABILITIES_META_KEY]: {
            extensions: own,
            elicitation: FORM_ONLY,
          },
        },
      });
  });

  it("declares it on each new connection of a run that goes step by step", async () => {
    const checkIds: MCPTasksCheckId[] = [
      "tasks-result-type-discipline",
      "tasks-inline-result",
    ];
    const fixture = await serve(ASKS_NAME, { beforeTask: asks("name", "s1") });
    const connect = () => suite(fixture, { checkIds, inputResponses: NAME });

    let step = await connect().runStep();
    let result = step;
    while (step.nextPoll) {
      step = await connect().runStep(structuredClone(step.nextPoll));
      result = combineTaskSteps(result, step, checkIds);
    }

    expect(calls(fixture, "server/discover").length).toBeGreaterThan(1);
    expect(declared(fixture)).toEqual([JSON.stringify(FORM_ONLY)]);
    expect(verdicts(result)).toEqual({
      "tasks-result-type-discipline": "passed",
      "tasks-inline-result": "passed",
    });
  });

  it.each([
    ["no answer is saved", {}],
    ["no saved answer can be sent", { inputResponses: { name: "Ada" } }],
  ])("declares nothing when %s", async (_when, setup) => {
    const fixture = await serve(ASKS_NAME, { beforeTask: asks("name", "s1") });

    await suite(fixture, {
      ...setup,
      checkIds: ["tasks-ttl-shape"],
      // Even when the host profile says it.
      clientCapabilities: { extensions, elicitation: WITH_URL },
    }).run();

    expect(declared(fixture)).toEqual([undefined]);
    expect(calls(fixture, "tools/call")).toHaveLength(1);
  });

  it("declares nothing to a 2025-11-25 server when nothing would answer there", async () => {
    const fixture = await serveLegacyTasksFixture();
    closers.push(fixture.close);

    await suite(fixture, {
      // No pin, so the version is the server's to choose.
      mcpProtocolVersion: undefined,
      toolName: LEGACY_TASK_TOOL_NAME,
      checkIds: ["tasks-ttl-shape"],
      clientCapabilities: {},
      inputResponses: NAME,
    }).run();

    const initialize = fixture.received.find(
      ({ method }) => method === "initialize"
    );
    expect(initialize?.params?.capabilities).toBeDefined();
    expect(initialize?.params?.capabilities).not.toHaveProperty("elicitation");
  });
});

describe("a question at the tool call, before there is a task (mrtr.mdx, tasks.md:591)", () => {
  const checkIds: MCPTasksCheckId[] = [
    "tasks-result-type-discipline",
    "tasks-ttl-shape",
    "tasks-inline-result",
  ];
  const ALL_PASSED = {
    "tasks-result-type-discipline": "passed",
    "tasks-ttl-shape": "passed",
    "tasks-inline-result": "passed",
  };

  it("gets the saved answer, and the same key in the task gets it too", async () => {
    const fixture = await serve(ASKS_NAME, { beforeTask: asks("name", "s1") });

    const result = await suite(fixture, {
      checkIds,
      inputResponses: NAME,
    }).run();

    expect(verdicts(result)).toEqual(ALL_PASSED);
    const [first, retry, ...more] = calls(fixture, "tools/call");
    expect(more).toEqual([]);
    expect(first.params).not.toHaveProperty("inputResponses");
    // MUST echo `requestState` exactly (mrtr.mdx:254).
    expect(retry.params).toMatchObject({
      name: TASK_TOOL_NAME,
      inputResponses: NAME,
      requestState: "s1",
    });
    expect(calls(fixture, "tasks/update")[0].params).toMatchObject({
      inputResponses: NAME,
    });
  });

  it("gets an answer in each round when the server asks in several", async () => {
    const rounds = [asks("name", "s1"), asks("city", "s2")];
    const fixture = await serve([WORKING, COMPLETED], {
      beforeTask: () => rounds.shift(),
    });

    const result = await suite(fixture, {
      checkIds,
      inputResponses: NAME_AND_CITY,
    }).run();

    expect(verdicts(result)).toEqual(ALL_PASSED);
    expect(
      calls(fixture, "tools/call").map(({ params }) =>
        Object.keys(params?.inputResponses ?? {})
      )
    ).toEqual([[], ["name"], ["city"]]);
  });

  it("gets the same answer on a later call, and only a repeat within one call stops", async () => {
    const answer = toolCallAnswersFor({
      serverConfig: { url: "https://example.test/mcp" },
      inputResponses: NAME,
    })!;
    const ask = (opId: string) =>
      answer({
        state: { opId },
        inputRequests: asks("name", "s1").inputRequests,
      } as never);

    expect(await ask("call 1")).toEqual(NAME);
    expect(await ask("call 2")).toEqual(NAME);
    await expect(ask("call 2")).rejects.toThrow('asked for "name" again');
  });

  describe("is setup to fix, never a server fault, when the saved answers do not get past it", () => {
    let attempt = 0;
    it.each([
      {
        when: "no answer is saved for it",
        beforeTask: asks("city", "s1"),
        inputResponses: NAME,
        says: 'the saved answers don\'t fit: no answer for "city"',
        toolCalls: 1,
      },
      {
        when: "the answer does not fit the form",
        beforeTask: asks("name", "s1"),
        inputResponses: { name: { action: "accept", content: { name: 7 } } },
        says: 'the answer to "name" doesn\'t match what it asked for',
        toolCalls: 1,
      },
      {
        // A server MAY ask again (mrtr.mdx:247).
        when: "the server asks the same again",
        beforeTask: () => asks("name", "s1"),
        inputResponses: NAME,
        says: 'The tool asked for "name" again after this check answered',
        toolCalls: 2,
      },
      {
        when: "the server keeps asking in other words",
        beforeTask: () => ({
          inputRequests: {
            name: {
              method: "elicitation/create",
              params: {
                mode: "form",
                message: `Try ${(attempt += 1)}: your name?`,
                requestedSchema: { type: "object", properties: {} },
              },
            },
          },
          requestState: "s1",
        }),
        inputResponses: NAME,
        says: "The tool kept asking for input and made no task",
        toolCalls: 11,
      },
    ])("$when", async ({ beforeTask, inputResponses, says, toolCalls }) => {
      const fixture = await serve([WORKING, COMPLETED], { beforeTask });

      const result = await suite(fixture, { checkIds, inputResponses }).run();

      expect(result.checks).toHaveLength(checkIds.length);
      for (const entry of result.checks) {
        expect(entry).toMatchObject({
          status: "skipped",
          skipReason: "could-not-run",
          error: { message: expect.stringContaining(says) },
          details: { missingInput: "tasksProbe" },
        });
        expect(entry.error?.message).toMatch(/in setup, then run again\.$/);
      }
      expect(calls(fixture, "tools/call")).toHaveLength(toolCalls);
      expect(fixture.tasks()).toEqual([]);
    });
  });

  it.each([
    [
      // MUST NOT, elicitation.mdx:81.
      "a mode the run did not declare",
      {
        method: "elicitation/create",
        params: {
          mode: "url",
          message: "Sign in",
          url: "https://example.test/sign-in",
          elicitationId: "e1",
        },
      },
    ],
    [
      // MUST NOT, mrtr.mdx:246.
      "a request the run did not declare",
      { method: "roots/list" },
    ],
  ])(
    "is still the server's fault when it asks for %s",
    async (_what, request) => {
      const fixture = await serve([WORKING, COMPLETED], {
        beforeTask: { inputRequests: { name: request }, requestState: "s1" },
      });

      const result = await suite(fixture, {
        checkIds,
        inputResponses: NAME,
      }).run();

      expect(verdicts(result)["tasks-result-type-discipline"]).toBe("failed");
      expect(calls(fixture, "tools/call")).toHaveLength(1);
    }
  );
});
