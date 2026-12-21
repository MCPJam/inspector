import { measurement } from "../fixtures/climb-measurement.js";
import { describe, expect, it, vi } from "vitest";
import {
  PlatformApiClient,
  getClimbChangesOperation,
  getClimbOperation,
  listClimbsOperation,
  startClimbOperation,
  stopClimbOperation,
  submitClimbRoundOperation,
} from "../../src/platform/index.js";
import { createSubmitClimbRoundOperation } from "../../src/platform/climb-operations.js";

const PROJECT = {
  id: "project-1",
  name: "Acme",
  description: null,
  icon: null,
  organizationId: "org-a",
  visibility: null,
  createdAt: 1,
  updatedAt: 2,
};
const http = (id: string, name: string) => ({
  id,
  name,
  projectId: PROJECT.id,
  enabled: true,
  transportType: "http",
  url: `https://${id}.test/mcp`,
  useOAuth: false,
  hasClientSecret: false,
});
const SERVERS = [
  http("real", "markets"),
  http("other", "search"),
  http("mock-1", "markets (mock)"),
];
const SUITE = {
  id: "suite-1",
  name: "Smoke",
  description: null,
  projectId: PROJECT.id,
  createdAt: 1,
  updatedAt: 2,
};
const CLIMB = {
  id: "climb-1",
  projectId: PROJECT.id,
  suiteId: SUITE.id,
  baselineRunId: "run-0",
  serverId: "real",
  targets: [
    { key: "pass_rate", kind: "pass_rate", title: "Pass rate" },
    { key: "tokens", kind: "tokens", title: "Tokens" },
  ],
  state: "ready",
  bestRunId: "run-0",
  createdAt: 1,
  updatedAt: 1,
};
const BASE = "/api/v1/projects/project-1";
const FACTS = { servers: [{ serverId: "other" }, { serverId: "real" }] };
const SETTLED_BASELINE = {
  mockServerId: "mock-1",
  mockVersion: 1,
  runId: "base",
  number: 0,
  kind: "baseline",
  status: "settled",
};
const ITERATIONS = {
  items: ["case-a", "case-b"].flatMap((testCaseId) =>
    [1, 2].map((iterationNumber) => ({ testCaseId, iterationNumber }))
  ),
};
const CASES = (...ids: string[]) => ({ items: ids.map((id) => ({ id })) });
const ENVIRONMENT = {
  id: "env-1",
  projectId: PROJECT.id,
  name: "Claude",
  hostId: "host-claude",
  modelSelection: {
    modelId: "anthropic/claude-sonnet-4-5",
    source: "mcpjam",
    settings: { reasoningEffort: "high" },
  },
  sandboxImageId: "img-1",
  skillSelection: { mode: "pinned", skills: [] },
  secretSelection: { names: ["TOKEN"] },
  pluginVersionIds: ["pv-1"],
  revision: 2,
  archived: false,
  createdAt: 1,
  updatedAt: 1,
};
const MOCK_READ = {
  view: "summary",
  id: "mock-1",
  name: "markets (mock)",
  baseServerId: "real",
  headVersion: 4,
  version: 4,
};

type Routes = Record<string, unknown | ((body: unknown) => unknown)>;

/** A client whose API answers from `routes`, recording every request as `METHOD path` with its body. */
function clientWith(routes: Routes) {
  const requests: Array<{ key: string; body?: unknown }> = [];
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ key: key + url.search, body });
    if (key === "GET /api/v1/projects")
      return Response.json({ items: [PROJECT] });
    if (key in routes) {
      const route = routes[key];
      const answer =
        typeof route === "function"
          ? (route as (b: unknown) => unknown)(body)
          : route;
      return answer instanceof Response ? answer : Response.json(answer);
    }
    throw new Error(`unexpected ${key}`);
  });
  const client = new PlatformApiClient({
    baseUrl: "https://api.test/api/v1",
    getAuth: () => "t",
    fetch: fetchMock as unknown as typeof fetch,
  });
  const bodyOf = (key: string) => requests.find((r) => r.key === key)?.body;
  return { client, requests, bodyOf };
}
const signal = new AbortController().signal;
const run = <I, O>(
  op: { execute(i: I, c: never): Promise<O> },
  input: I,
  client: PlatformApiClient
) => op.execute(input, { client, signal } as never);
const fail = async (promise: Promise<unknown>) =>
  String(((await promise.catch((e: unknown) => e)) as Error).message);

describe("climb operations", () => {
  it("start_climb resolves the server and posts the run, server and targets", async () => {
    const { client, bodyOf } = clientWith({
      [`GET ${BASE}/servers`]: { items: SERVERS },
      [`POST ${BASE}/climbs`]: { id: "climb-1" },
    });
    const targets = [
      { kind: "pass_rate" as const },
      { kind: "finding" as const, findingId: "f1" },
    ];
    const result = await run(
      startClimbOperation,
      { run: "run-0", server: "markets", targets },
      client
    );
    expect(bodyOf(`POST ${BASE}/climbs`)).toEqual({
      runId: "run-0",
      serverId: "real",
      targets,
    });
    expect(result.climbId).toBe("climb-1");
    expect(result).not.toHaveProperty("warning");
  });

  it("start_climb warns when the climb's client sends every tool on every step", async () => {
    const start = async (runContext?: Record<string, unknown>) => {
      const { client } = clientWith({
        [`GET ${BASE}/servers`]: { items: SERVERS },
        [`POST ${BASE}/climbs`]: {
          id: "climb-1",
          ...(runContext ? { runContext } : {}),
        },
      });
      return run(
        startClimbOperation,
        { run: "run-0", server: "markets" },
        client
      );
    };
    const off = {
      hostConfigId: "host-1",
      clientName: "MCPJam",
      models: ["model-a"],
      progressiveTools: "off",
    };
    const warned = await start(off);
    expect(warned.runContext).toEqual(off);
    expect(warned.warning).toMatch(
      /^MCPJam has Progressive tools off, so every round sends the model every tool's definition on every step\./
    );
    expect(warned.warning).toMatch(
      /run the suite on a client with Progressive tools on or Auto and climb from that run\.$/
    );
    for (const progressiveTools of ["on", "auto", "native"]) {
      expect(await start({ ...off, progressiveTools })).not.toHaveProperty(
        "warning"
      );
    }
    // A platform that does not say leaves the warning out.
    expect(await start()).not.toHaveProperty("warning");
    expect(
      (await start({ models: ["model-a"], progressiveTools: "off" })).warning
    ).toMatch(/^The baseline run's client has Progressive tools off/);
  });

  it("get, list and stop use the climb routes", async () => {
    const read = { climb: CLIMB, baseline: {}, rounds: [] };
    const previewTargets = [
      {
        kind: "preview",
        serverId: "server",
        buildId: "build",
        catalogHash: "a".repeat(64),
        name: "Search",
        expiresAt: 2000000000000,
        allowedTools: ["search"],
      },
    ];
    const { client, requests } = clientWith({
      [`GET ${BASE}/climbs/climb-1`]: read,
      [`GET ${BASE}/climbs`]: { climbs: [CLIMB], previewTargets },
      [`POST ${BASE}/climbs/climb-1/stop`]: { stopped: true },
    });
    expect(
      (await run(getClimbOperation, { climb: "climb-1" }, client)).climb
    ).toEqual(CLIMB);
    const listed = await run(listClimbsOperation, {}, client);
    expect(listed.climbs).toEqual([CLIMB]);
    expect(listed.previewTargets).toEqual(previewTargets);
    expect(listed.historyCoverage).toBe("bounded");
    expect(
      (await run(stopClimbOperation, { climb: "climb-1" }, client)).stopped
    ).toBe(true);
    expect(
      requests.map((r) => r.key).filter((key) => !key.endsWith("/projects"))
    ).toEqual([
      `GET ${BASE}/climbs/climb-1`,
      `GET ${BASE}/climbs`,
      `POST ${BASE}/climbs/climb-1/stop`,
    ]);
  });

  it("get_climb carries the run's client and models, and a member's reason and time, as the platform answers them", async () => {
    const runContext = {
      hostConfigId: "host-1",
      clientName: "Cursor",
      models: ["model-a"],
    };
    const decided = {
      measurement,
      climbId: "climb-1",
      number: 1,
      kind: "change",
      mockServerId: "mock-1",
      mockVersion: 2,
      summary: "Clearer search description",
      aimKey: "pass_rate",
      runId: "run-1",
      againstRunId: "run-0",
      status: "settled",
      verdict: "kept",
      reasons: ["aim_did_not_move"],
      moves: [],
      decidedBy: "member",
      decisionReason:
        "The finding cleared; the pass rate fell on the real tool's timeouts.",
      decidedAt: 1_765_000_000_000,
      createdAt: 1,
      settledAt: 2,
    };
    const older = { ...CLIMB, id: "climb-0" };
    const { client } = clientWith({
      [`GET ${BASE}/climbs/climb-1`]: {
        climb: { ...CLIMB, runContext },
        baseline: {},
        rounds: [SETTLED_BASELINE, decided],
      },
      [`GET ${BASE}/climbs`]: { climbs: [{ ...CLIMB, runContext }, older] },
    });
    const read = await run(getClimbOperation, { climb: "climb-1" }, client);
    expect(read.climb.runContext).toEqual(runContext);
    expect(read.rounds[1]).toEqual(decided);
    expect(read.rounds[0]).not.toHaveProperty("measurement");
    expect(read.rounds[1]?.measurement?.parent.next).toBe("add_matched_cases");
    // A climb from before the platform recorded them reads without them.
    const listed = await run(listClimbsOperation, {}, client);
    expect(listed.climbs.map((c) => c.runContext)).toEqual([
      runContext,
      undefined,
    ]);
  });
});

describe("get_climb_changes", () => {
  it("reads the hand-over, or one round's changes with `round`", async () => {
    const handOver = {
      view: "hand_over",
      climbId: "climb-1",
      server: { id: "real", name: "markets" },
      listing: "saved",
      bestRound: 2,
      fromVersion: 1,
      toVersion: 3,
      keptRounds: [
        { number: 2, summary: "Clearer search description", decidedBy: "rule" },
      ],
      revertedInside: [],
      keptElsewhere: [],
      changes: [
        {
          target: "tool",
          name: "search",
          path: "tools.search.description",
          instruction: "Change it.",
          now: "a",
          to: "b",
        },
      ],
      prompt: "Change the MCP server",
    };
    const roundView = {
      view: "round",
      climbId: "climb-1",
      round: 1,
      against: 0,
      changes: [],
      skillEvidence: {
        attribution: "unverified",
        parent: { status: "changed", changedCases: ["search"] },
      },
    };
    const { client, requests } = clientWith({
      [`GET ${BASE}/climbs/climb-1/changes`]: (
        /* the query is checked below */
      ) => (requests.at(-1)?.key.includes("round=") ? roundView : handOver),
    });
    const read = await run(
      getClimbChangesOperation,
      { climb: "climb-1" },
      client
    );
    expect(read).toMatchObject(handOver);
    expect(read.project).toMatchObject({ id: PROJECT.id });
    expect(
      await run(
        getClimbChangesOperation,
        { climb: "climb-1", round: 1 },
        client
      )
    ).toMatchObject(roundView);
    expect(
      requests.map((r) => r.key).filter((key) => !key.endsWith("/projects"))
    ).toEqual([
      `GET ${BASE}/climbs/climb-1/changes`,
      `GET ${BASE}/climbs/climb-1/changes?round=1`,
    ]);
  });
});

describe("submit_climb_round", () => {
  const baseRoutes = (
    over: Partial<typeof CLIMB> = {},
    rounds: unknown[] = [SETTLED_BASELINE]
  ): Routes => ({
    [`GET ${BASE}/servers`]: { items: SERVERS },
    [`GET ${BASE}/climbs/climb-1`]: {
      experimentLaunchVersion: 1,
      climb: { ...CLIMB, ...over },
      baseline: {},
      rounds,
    },
    [`GET ${BASE}/eval-runs/run-0/iterations`]: ITERATIONS,
    [`GET ${BASE}/eval-suites/suite-1/cases`]: CASES("case-a", "case-b"),
    [`GET ${BASE}/eval-runs/run-0/server-facts`]: FACTS,
    [`GET ${BASE}/mock-servers/mock-1`]: MOCK_READ,
  });
  const input = {
    requestKey: "retry-1",
    climb: "climb-1",
    mock: "markets (mock)",
    aim: "pass_rate",
    summary: "Clearer search description",
  };

  const launch = `POST ${BASE}/climbs/climb-1/launch`;
  const serversRoutes = {
    ...baseRoutes(),
    [`GET ${BASE}/eval-runs/run-0`]: {
      id: "run-0",
      suiteId: "suite-1",
      status: "completed",
      environment: null,
    },
    [`GET ${BASE}/eval-suites`]: { items: [SUITE] },
  };
  it("requires launch support before spending", async () => {
    const { client, requests } = clientWith({
      ...serversRoutes,
      [`GET ${BASE}/climbs/climb-1`]: {
        climb: CLIMB,
        rounds: [SETTLED_BASELINE],
      },
    });
    await expect(run(submitClimbRoundOperation, input, client)).rejects.toThrow(
      /launch/i
    );
    expect(requests.filter((r) => r.key.startsWith("POST"))).toEqual([]);
  });

  it.each(["tools", "skills", "both"] as const)(
    "expands %s from the saved parent only",
    async (removeAll) => {
      const tool = { kind: "tool", name: "lookup" };
      const skill = { kind: "skill", name: "skill://lookup/SKILL.md" };
      const best = {
        ...SETTLED_BASELINE,
        kind: "change",
        runId: "best",
        number: 1,
        mockVersion: 2,
      };
      const selection = { bestRunId: best.runId, bestRound: best.number };
      const { client, requests, bodyOf } = clientWith({
        ...serversRoutes,
        ...baseRoutes(selection, [SETTLED_BASELINE, best]),
        [launch]: { runId: "run-7", number: 2 },
        [`GET ${BASE}/mock-servers/mock-1`]: () => {
          const query = new URLSearchParams(requests.at(-1)?.key.split("?")[1]);
          if (!query.has("family")) return MOCK_READ;
          expect(query.get("version")).toBe("2");
          const family = query.get("family");
          return {
            view: "list",
            family,
            id: "mock-1",
            version: Number(query.get("version")),
            listing: "saved",
            entries: [
              {
                kind: "real",
                name: family === "tools" ? tool.name : skill.name,
              },
              { kind: "edited", name: "hidden", hidden: true },
              { kind: "added", name: "extra" },
              ...(family === "resources"
                ? [{ kind: "real", name: "file://docs" }]
                : []),
            ],
            page: { end: true },
          };
        },
      });
      await run(
        submitClimbRoundOperation,
        { ...input, removeAll, liveSkillsEnabled: true },
        client
      );
      expect(bodyOf(launch)).toMatchObject({
        experiment: {
          liveSkillsEnabled: true,
          removals:
            removeAll === "tools"
              ? [tool]
              : removeAll === "skills"
                ? [skill]
                : [tool, skill],
        },
      });
    }
  );

  it("refuses a skill removal without an explicit opt-in before starting a round", async () => {
    const { client, requests } = clientWith(serversRoutes);
    await expect(
      run(
        submitClimbRoundOperation,
        {
          ...input,
          removals: [{ kind: "skill", name: "skill://lookup/SKILL.md" }],
        },
        client
      )
    ).rejects.toThrow(/liveSkillsEnabled/);
    expect(requests.filter((r) => r.key.startsWith("POST"))).toEqual([]);
  });

  it("replays the same isolated servers request after a lost response", async () => {
    let lost = true;
    const { client, requests } = clientWith({
      ...serversRoutes,
      [launch]: () => {
        if (lost) {
          lost = false;
          throw new TypeError("lost reply");
        }
        return {
          number: 3,
          runId: "run-7",
          suiteId: "suite-1",
          status: "running",
          caseUpsert: {},
          servers: [],
        };
      },
    });
    expect(await run(submitClimbRoundOperation, input, client)).toMatchObject({
      climb: "climb-1",
      round: 3,
      runId: "run-7",
      version: 4,
    });
    const post = {
      key: launch,
      body: {
        launch: {
          suiteId: "suite-1",
          serverIds: ["other", "mock-1"],
          serverNames: ["search", "markets (mock)"],
          iterationOverride: 2,
        },
        experiment: {
          version: 1,
          requestKey: "retry-1",
          baselineRunId: "run-0",
          parentRunId: "base",
          mockServerId: "mock-1",
          mockVersion: 4,
          kind: "change",
          aimKey: "pass_rate",
          summary: input.summary,
          removals: [],
        },
      },
    };
    expect(requests.filter((r) => r.key.startsWith("POST"))).toEqual([
      post,
      post,
    ]);
  });

  const envBaseline = {
    id: "run-0",
    suiteId: "suite-1",
    status: "completed",
    environment: { id: "env-1", name: "Claude", revision: 2 },
    client: { id: "host-claude", name: "Claude Code", source: "environment" },
  };
  const envRoutes = (
    environment: object = ENVIRONMENT,
    caps: object = { ephemeralEnvironmentLaunch: true }
  ): Routes => ({
    ...baseRoutes(),
    [`GET ${BASE}/eval-suites/suite-1/cases`]: CASES(
      "case-a",
      "case-b",
      "case-c"
    ),
    [`GET ${BASE}/eval-runs/run-0`]: envBaseline,
    [`GET ${BASE}/environments/env-1`]: environment,
    [`GET ${BASE}/environments/capabilities`]: caps,
  });

  it("composes every field of the baseline's environment with the swapped servers, one cell, the same cases and iterations", async () => {
    const launched: unknown[] = [];
    const operation = createSubmitClimbRoundOperation({
      async execute(request) {
        launched.push(request);
        return { runId: "run-8", roundNumber: 3 } as never;
      },
    });
    const { client } = clientWith(envRoutes());
    await run(operation, { ...input, version: 4, kind: "change" }, client);
    expect(launched).toEqual([
      {
        project: "project-1",
        suite: "suite-1",
        cases: ["case-a", "case-b"],
        iterations: 2,
        compose: {
          client: "host-claude",
          servers: ["other", "mock-1"],
          modelSelection: ENVIRONMENT.modelSelection,
          computer: "img-1",
          skills: ENVIRONMENT.skillSelection,
          secrets: ENVIRONMENT.secretSelection,
          pluginVersionIds: ["pv-1"],
        },
      },
    ]);
  });

  it("preserves the explicit live skill opt-in with a composed environment", async () => {
    const execute = vi.fn().mockResolvedValue({ runId: "r", roundNumber: 2 });
    const operation = createSubmitClimbRoundOperation({ execute });
    await run(
      operation,
      { ...input, liveSkillsEnabled: true },
      clientWith(envRoutes()).client
    );
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        compose: expect.objectContaining({ servers: ["other", "mock-1"] }),
      }),
      expect.anything(),
      expect.objectContaining({
        experiment: expect.objectContaining({ liveSkillsEnabled: true }),
      })
    );
  });

  it("refuses a composed round the platform cannot repeat exactly", async () => {
    const launched = vi.fn();
    const operation = createSubmitClimbRoundOperation({ execute: launched });
    const refused = async (routes: Routes) =>
      fail(run(operation, input, clientWith(routes).client));
    expect(
      await refused(envRoutes({ ...ENVIRONMENT, egressPolicy: "closed" }))
    ).toContain('sets "egressPolicy"');
    expect(await refused(envRoutes({ ...ENVIRONMENT, revision: 3 }))).toContain(
      "environment changed since the run"
    );
    expect(await refused(envRoutes(ENVIRONMENT, {}))).toContain(
      "without attaching it to the suite"
    );
    expect(launched).not.toHaveBeenCalled();
  });

  it("refuses a version other than the mock's current one, since the run uses the mock as it is now", async () => {
    const launched = vi.fn();
    const operation = createSubmitClimbRoundOperation({ execute: launched });
    const { client } = clientWith(envRoutes());
    expect(
      await fail(run(operation, { ...input, version: 2 }, client))
    ).toContain("The mock is at version 4");
    expect(launched).not.toHaveBeenCalled();
  });

  it("refuses before starting any run: a change with no aim, an unknown aim, a stopped climb, a server the baseline did not use", async () => {
    const launched = vi.fn();
    const operation = createSubmitClimbRoundOperation({ execute: launched });
    const noEnv = {
      [`GET ${BASE}/eval-runs/run-0`]: {
        id: "run-0",
        suiteId: "suite-1",
        status: "completed",
        environment: null,
      },
    };
    const { client } = clientWith({ ...baseRoutes(), ...noEnv });
    expect(
      await fail(run(operation, { ...input, aim: undefined }, client))
    ).toContain("needs `aim`");
    expect(
      await fail(run(operation, { ...input, aim: "goal" }, client))
    ).toContain("Its targets are: pass_rate, tokens");
    const stopped = clientWith({
      ...baseRoutes({ state: "stopped" }),
      ...noEnv,
    });
    expect(await fail(run(operation, input, stopped.client))).toContain(
      "stopped"
    );
    const other = clientWith({
      ...baseRoutes({ serverId: "elsewhere" }),
      ...noEnv,
    });
    expect(await fail(run(operation, input, other.client))).toContain(
      "cannot take the climb's server's place"
    );
    const first = clientWith({ ...baseRoutes({}, []), ...noEnv });
    expect(await fail(run(operation, input, first.client))).toContain(
      "settled baseline round first"
    );
    const busy = clientWith({
      ...baseRoutes({}, [
        SETTLED_BASELINE,
        { number: 1, kind: "change", status: "running" },
      ]),
      ...noEnv,
    });
    expect(await fail(run(operation, input, busy.client))).toContain(
      "still running"
    );
    const attached = clientWith({
      ...baseRoutes(),
      [`GET ${BASE}/eval-runs/run-0`]: {
        id: "run-0",
        suiteId: "suite-1",
        status: "completed",
        environment: null,
        client: { id: "h", name: "Claude Code", source: "attached_host" },
      },
    });
    expect(await fail(run(operation, input, attached.client))).toContain(
      "cannot name a client"
    );
    expect(launched).not.toHaveBeenCalled();
  });

  const noEnvBaseline = {
    id: "run-0",
    suiteId: "suite-1",
    status: "completed",
    environment: null,
  };
  const launcher = () => {
    const launched: Array<Record<string, unknown>> = [];
    const operation = createSubmitClimbRoundOperation({
      async execute(request) {
        launched.push(request as Record<string, unknown>);
        return { runId: "run-8", roundNumber: 3 } as never;
      },
    });
    return { launched, operation };
  };

  it("refuses a mock of another server, or of none, before starting any run", async () => {
    const { launched, operation } = launcher();
    const withMock = (mock: object) =>
      clientWith({
        ...baseRoutes(),
        [`GET ${BASE}/eval-runs/run-0`]: noEnvBaseline,
        [`GET ${BASE}/mock-servers/mock-1`]: mock,
      }).client;
    expect(
      await fail(
        run(operation, input, withMock({ ...MOCK_READ, baseServerId: "other" }))
      )
    ).toContain('"markets (mock)" is not a mock of this climb\'s server');
    expect(
      await fail(
        run(operation, input, withMock({ ...MOCK_READ, baseServerId: null }))
      )
    ).toContain("is not a mock of this climb's server");
    expect(launched).toEqual([]);
  });

  it("repeats the baseline's one-off account on each server it keeps, and leaves case and suite choices to the run", async () => {
    const { launched, operation } = launcher();
    const accounts = [
      // A one-off account on a server the round keeps: repeated.
      {
        serverId: "other",
        accountId: "acct-staging",
        name: "staging",
        kind: "project",
        cases: [
          { testCaseId: "case-a", source: "run" },
          { testCaseId: "case-b", source: "run" },
        ],
      },
      // The climb's own server is the mock in the round: not repeated.
      {
        serverId: "real",
        accountId: "acct-real",
        name: "real",
        kind: "project",
        cases: [{ testCaseId: "case-a", source: "run" }],
      },
      // Chosen by the case and by the suite: the round's run chooses them again.
      {
        serverId: "other",
        accountId: "acct-case",
        name: "case pick",
        kind: "project",
        cases: [{ testCaseId: "case-c", source: "case" }],
      },
    ];
    const { client } = clientWith({
      ...baseRoutes(),
      [`GET ${BASE}/eval-runs/run-0`]: { ...noEnvBaseline, accounts },
    });
    await run(operation, input, client);
    expect(launched[0]).toMatchObject({
      accounts: [{ serverId: "other", accountId: "acct-staging" }],
      servers: ["other", "mock-1"],
    });

    const { launched: plain, operation: second } = launcher();
    const suiteOnly = [
      {
        serverId: "other",
        accountId: "acct-suite",
        name: "suite",
        kind: "project",
        cases: [{ testCaseId: "case-a", source: "suite" }],
      },
    ];
    await run(
      second,
      input,
      clientWith({
        ...baseRoutes(),
        [`GET ${BASE}/eval-runs/run-0`]: {
          ...noEnvBaseline,
          accounts: suiteOnly,
        },
      }).client
    );
    expect(plain[0]).not.toHaveProperty("accounts");
  });

  it("refuses a one-off account it cannot repeat, before starting any run", async () => {
    const { launched, operation } = launcher();
    const accounts = [
      {
        serverId: "other",
        name: "staging",
        kind: "project",
        cases: [{ testCaseId: "case-a", source: "run" }],
      },
    ];
    const { client } = clientWith({
      ...baseRoutes(),
      [`GET ${BASE}/eval-runs/run-0`]: { ...noEnvBaseline, accounts },
    });
    expect(await fail(run(operation, input, client))).toContain(
      'one-off account "staging"'
    );
    expect(launched).toEqual([]);
  });

  it("runs the baseline's cases by id: refuses a replaced case even when the count is the same, and names them when the suite has more", async () => {
    const { launched, operation } = launcher();
    const suiteWith = (...ids: string[]) =>
      clientWith({
        ...baseRoutes(),
        [`GET ${BASE}/eval-runs/run-0`]: noEnvBaseline,
        [`GET ${BASE}/eval-suites/suite-1/cases`]: CASES(...ids),
      }).client;
    // The author replaced case-b with case-c: still two cases.
    expect(
      await fail(run(operation, input, suiteWith("case-a", "case-c")))
    ).toContain("case case-b is no longer in the suite");
    expect(launched).toEqual([]);
    await run(operation, input, suiteWith("case-c", "case-a", "case-b"));
    expect(launched[0]).toMatchObject({
      cases: ["case-a", "case-b"],
      iterations: 2,
    });
    await run(operation, input, suiteWith("case-b", "case-a"));
    expect(launched[1]).not.toHaveProperty("cases");
  });

  it("refuses when it cannot read all of the baseline's iterations", async () => {
    const { launched, operation } = launcher();
    const { client } = clientWith({
      ...baseRoutes(),
      [`GET ${BASE}/eval-runs/run-0`]: noEnvBaseline,
      [`GET ${BASE}/eval-runs/run-0/iterations`]: {
        ...ITERATIONS,
        nextCursor: "more",
      },
    });
    expect(await fail(run(operation, input, client))).toContain(
      "more iterations than a round can read"
    );
    expect(launched).toEqual([]);
  });

  it("refuses a change round once 10 change rounds are kept or reverted, before starting any run", async () => {
    const changes = (verdicts: string[]) =>
      verdicts.map((verdict, i) => ({
        number: i + 1,
        kind: "change",
        status: "settled",
        verdict,
      }));
    const nineDecided = Array.from({ length: 9 }, (_, i) =>
      i < 5 ? "reverted" : "kept"
    );
    const { launched, operation } = launcher();
    const full = clientWith({
      ...baseRoutes({}, [
        SETTLED_BASELINE,
        ...changes([...nineDecided, "kept"]),
      ]),
      [`GET ${BASE}/eval-runs/run-0`]: noEnvBaseline,
    });
    const refused = (await run(operation, input, full.client).catch(
      (e: unknown) => e
    )) as { message: string; details?: { code?: string } };
    expect(refused.message).toContain("reached its limit of 10 change rounds");
    expect(refused.details?.code).toBe("CLIMB_ROUND_LIMIT");
    expect(launched).toEqual([]);
    // A round left not decided is a retry, not one of the ten.
    const retried = clientWith({
      ...baseRoutes({}, [
        SETTLED_BASELINE,
        ...changes([...nineDecided, "not_decided"]),
      ]),
      [`GET ${BASE}/eval-runs/run-0`]: noEnvBaseline,
    });
    await run(operation, input, retried.client);
    expect(launched).toHaveLength(1);
  });

  it("refuses a baseline round while another round is running", async () => {
    const { launched, operation } = launcher();
    const busy = clientWith({
      ...baseRoutes({}, [{ number: 0, kind: "baseline", status: "running" }]),
      [`GET ${BASE}/eval-runs/run-0`]: noEnvBaseline,
    });
    expect(
      await fail(
        run(
          operation,
          { ...input, kind: "baseline", aim: undefined },
          busy.client
        )
      )
    ).toContain("still running");
    expect(launched).toEqual([]);
  });

  it.each([403, 409])(
    "never retries or cancels on a definitive %i refusal",
    async (status) => {
      const { client, requests } = clientWith({
        ...serversRoutes,
        [launch]: () =>
          Response.json(
            { code: "CONFLICT", message: "Launch refused" },
            { status }
          ),
      });
      await expect(
        run(submitClimbRoundOperation, input, client)
      ).rejects.toThrow("Launch refused");
      expect(
        requests.filter((r) => r.key.startsWith("POST")).map((r) => r.key)
      ).toEqual([launch]);
    }
  );

  const own = {
    number: 2,
    status: "settled",
    kind: "change",
    climbId: CLIMB.id,
    mockServerId: "mock-1",
    mockVersion: 2,
    requestKey: input.requestKey,
    retryOwned: true,
    parentRunId: "base",
    runId: "run-9",
    summary: input.summary,
    aimKey: input.aim,
    removals: [],
  };
  const updatedHead = {
    experimentLaunchVersion: 1,
    climb: CLIMB,
    mock: {
      id: "mock-1",
      headVersion: 4,
      signIn: { faultsOn: ["timeout"], differsFromBaseline: true },
    },
    rounds: [SETTLED_BASELINE, own],
  };

  it("returns only the caller's saved receipt after a later mock version changes sign-in", async () => {
    const other = {
      ...own,
      number: 1,
      runId: "another",
      retryOwned: undefined,
    };
    const { client, requests } = clientWith({
      ...baseRoutes(),
      [`GET ${BASE}/climbs/climb-1`]: {
        ...updatedHead,
        climb: {
          ...CLIMB,
          state: "stopped",
          bestRound: own.number,
          bestRunId: own.runId,
        },
        rounds: [SETTLED_BASELINE, other, own],
      },
    });
    expect(await run(submitClimbRoundOperation, input, client)).toMatchObject({
      climb: CLIMB.id,
      round: 2,
      version: 2,
      runId: "run-9",
      mock: { id: "mock-1" },
    });
    expect(requests.map((r) => r.key)).toContain(
      `GET ${BASE}/mock-servers/mock-1`
    );
    expect(
      requests.some(
        (r) => r.key.startsWith("POST") || r.key.includes("/eval-runs")
      )
    ).toBe(false);
  });

  it("recovers a baseline receipt even when the new head has faults", async () => {
    const saved = {
      ...own,
      number: 0,
      kind: "baseline",
      parentRunId: CLIMB.baselineRunId,
      aimKey: undefined,
    };
    const { client, requests } = clientWith({
      ...baseRoutes(),
      [`GET ${BASE}/climbs/climb-1`]: { ...updatedHead, rounds: [saved] },
    });
    expect(
      await run(
        submitClimbRoundOperation,
        {
          ...input,
          kind: "baseline",
          aim: undefined,
          version: 2,
        },
        client
      )
    ).toMatchObject({ round: 0, runId: "run-9", version: 2 });
    expect(requests.some((r) => r.key.startsWith("POST"))).toBe(false);
  });

  it("checks the current preview gate, actor and mock access before returning a receipt", async () => {
    const denied = () =>
      Response.json(
        { code: "FORBIDDEN", message: "Access revoked" },
        { status: 403 }
      );
    for (const override of [
      { [`GET ${BASE}/climbs/climb-1`]: denied },
      { [`GET ${BASE}/mock-servers/mock-1`]: denied },
      {
        [`GET ${BASE}/climbs/climb-1`]: {
          ...updatedHead,
          experimentLaunchVersion: undefined,
        },
      },
    ]) {
      const { client, requests } = clientWith({
        ...baseRoutes(),
        [`GET ${BASE}/climbs/climb-1`]: updatedHead,
        ...override,
      });
      await expect(
        run(submitClimbRoundOperation, input, client)
      ).rejects.toThrow(/Access revoked|launch is unavailable/);
      expect(requests.some((r) => r.key.startsWith("POST"))).toBe(false);
    }
  });

  it("refuses a changed request instead of returning an unrelated receipt", async () => {
    const { client, requests } = clientWith({
      ...baseRoutes(),
      [`GET ${BASE}/climbs/climb-1`]: updatedHead,
    });
    for (const change of [
      { version: 4 },
      { parent: 2 },
      { summary: "Different" },
      { aim: "tokens" },
      { removals: [{ kind: "tool" as const, name: "lookup" }] },
      { liveSkillsEnabled: true as const },
    ]) {
      await expect(
        run(submitClimbRoundOperation, { ...input, ...change }, client)
      ).rejects.toThrow("request key");
    }
    expect(requests.some((r) => r.key.startsWith("POST"))).toBe(false);
  });

  it("checks skill opt-in and all removals even for an owned receipt", async () => {
    const group = [{ kind: "skill" as const, name: "skill://lookup/SKILL.md" }];
    const original = {
      ...input,
      removals: group,
      liveSkillsEnabled: true as const,
    };
    const saved = { ...own, removals: group, liveSkillsEnabled: true };
    const { client, requests } = clientWith({
      ...baseRoutes(),
      [`GET ${BASE}/climbs/climb-1`]: {
        ...updatedHead,
        rounds: [SETTLED_BASELINE, saved],
      },
    });
    expect(
      await run(submitClimbRoundOperation, original, client)
    ).toMatchObject({ round: 2, version: 2 });
    await expect(
      run(submitClimbRoundOperation, { ...input, removals: group }, client)
    ).rejects.toThrow("request key");
    await expect(
      run(submitClimbRoundOperation, { ...original, removals: [] }, client)
    ).rejects.toThrow("request key");
    expect(requests.some((r) => r.key.startsWith("POST"))).toBe(false);
  });

  it.each([
    { parentRunId: "base", expectedVersion: "1" },
    { parentRunId: "earlier", expectedVersion: "2" },
  ])(
    "re-expands removeAll against $parentRunId when the best round changes",
    async ({ parentRunId, expectedVersion }) => {
      const earlier = {
        ...SETTLED_BASELINE,
        kind: "change",
        runId: "earlier",
        number: 1,
        mockVersion: 2,
      };
      const saved = {
        ...own,
        mockVersion: 3,
        parentRunId,
        removals: [{ kind: "tool", name: "lookup" }],
      };
      const selection = { bestRunId: saved.runId, bestRound: saved.number };
      const versions: (string | null)[] = [];
      const { client, requests } = clientWith({
        ...baseRoutes(selection, [SETTLED_BASELINE, earlier, saved]),
        [`GET ${BASE}/mock-servers/mock-1`]: () => {
          const params = new URLSearchParams(
            requests.at(-1)?.key.split("?")[1]
          );
          if (!params.has("family")) return MOCK_READ;
          versions.push(params.get("version"));
          return {
            view: "list",
            family: "tools",
            id: "mock-1",
            version: Number(params.get("version")),
            listing: "saved",
            entries: [{ kind: "real", name: "lookup" }],
            page: { end: true },
          };
        },
      });
      expect(
        await run(
          submitClimbRoundOperation,
          { ...input, removeAll: "tools" },
          client
        )
      ).toMatchObject({ round: 2, version: 3 });
      expect(versions).toEqual([expectedVersion]);
      expect(requests.some((r) => r.key.startsWith("POST"))).toBe(false);
    }
  );

  it("still checks the current mock for new keys and other actors, even if a receipt exists", async () => {
    for (const row of [
      { ...own, retryOwned: undefined },
      { ...own, requestKey: "previous" },
    ]) {
      const { client, requests } = clientWith({
        ...serversRoutes,
        [`GET ${BASE}/climbs/climb-1`]: {
          ...updatedHead,
          rounds: [SETTLED_BASELINE, row],
        },
      });
      await expect(
        run(submitClimbRoundOperation, input, client)
      ).rejects.toThrow("faults on");
      await expect(
        run(submitClimbRoundOperation, { ...input, version: 2 }, client)
      ).rejects.toThrow("version 4");
      expect(requests.some((r) => r.key.startsWith("POST"))).toBe(false);
    }
  });

  it("counts settled experiments awaiting review against the limit", async () => {
    const changes = Array.from({ length: 10 }, (_, i) => ({
      number: i + 1,
      kind: "change",
      status: "settled",
      parentRunId: "base",
      verdict: "not_decided",
    }));
    const { client, requests } = clientWith({
      ...serversRoutes,
      ...baseRoutes({}, [SETTLED_BASELINE, ...changes]),
    });
    await expect(run(submitClimbRoundOperation, input, client)).rejects.toThrow(
      "limit of 10"
    );
    expect(requests.some((r) => r.key.startsWith("POST"))).toBe(false);
  });

  it("runs a baseline round without an aim", async () => {
    const { client, bodyOf } = clientWith({
      ...serversRoutes,
      ...baseRoutes({}, []),
      [launch]: { runId: "run-9", number: 0 },
    });
    await run(
      submitClimbRoundOperation,
      {
        requestKey: "baseline",
        climb: "climb-1",
        mock: "markets (mock)",
        summary: "Unchanged mock",
        kind: "baseline",
      },
      client
    );
    expect(bodyOf(launch)).toMatchObject({
      experiment: {
        mockServerId: "mock-1",
        mockVersion: 4,
        parentRunId: "run-0",
        kind: "baseline",
        summary: "Unchanged mock",
      },
    });
  });
});

describe("hosted Experiment rounds", () => {
  it("starts directly with an objective, with or without an observation", async () => {
    const { startExperimentOperation } =
      await import("../../src/platform/experiment-round-operation.js");
    for (const reason of [{}, { findingId: "reason" }]) {
      const route = `POST ${BASE}/climbs`;
      const { client, bodyOf } = clientWith({ [route]: { id: "climb-1" } });
      const input = {
        runId: "run-0",
        serverId: "real",
        objective: "tokens" as const,
        ...reason,
      };
      await expect(
        startExperimentOperation.execute(input, { client })
      ).resolves.toEqual({ id: "climb-1" });
      expect(bodyOf(route)).toEqual(input);
    }
  });

  it("passes registered IDs and exact pins through the isolated launch endpoint", async () => {
    const { submitExperimentRoundOperation: operation } =
      await import("../../src/platform/experiment-round-operation.js");
    const route = `POST ${BASE}/climbs/climb-1/launch`;
    const { client, bodyOf } = clientWith({
      [`GET ${BASE}/climbs/climb-1`]: {
        climb: CLIMB,
        experimentLaunchVersion: 1,
        rounds: [SETTLED_BASELINE],
      },
      [route]: { runId: "changed", number: 1 },
    });
    const input = operation.inputSchema.parse({
      climbId: "climb-1",
      kind: "change",
      requestKey: "change-1",
      summary: "Shorter search results",
      aimKey: "tokens",
      planHash: "plan",
      controlRunId: "base",
      control: {
        kind: "preview",
        serverId: "real",
        buildId: "search-001",
        catalogHash: "a".repeat(64),
      },
      candidate: {
        kind: "preview",
        serverId: "preview",
        buildId: "search-002",
        catalogHash: "b".repeat(64),
      },
    });
    await expect(operation.execute(input, { client })).resolves.toMatchObject({
      runId: "changed",
    });
    expect(bodyOf(route)).toMatchObject({
      experiment: {
        parentRunId: "base",
        pair: {
          control: input.control,
          candidate: input.candidate,
          planHash: "plan",
        },
      },
      launch: { serverIds: ["preview"] },
    });
    expect(
      operation.inputSchema.safeParse({
        ...input,
        url: "https://preview.example.com",
      }).success
    ).toBe(false);
    await expect(
      operation.execute({ ...input, controlRunId: "missing" }, { client })
    ).rejects.toThrow("settled parent");
  });
});
