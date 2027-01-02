import { measurement } from "../../../../../sdk/tests/fixtures/climb-measurement.js";
/**
 * The climb routes. Convex is mocked at `convex/browser`, so
 * these prove the gateway: what it forwards, what it adds (the channel an
 * agent's writes came through), what it refuses before the backend is called,
 * and how a backend refusal is answered. The backend's rules are covered there.
 */
import { roundSkills } from "../../../../../sdk/tests/fixtures/round-skills.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";

const mocks = vi.hoisted(() => ({
  guest: vi.fn(),
  query: vi.fn(),
  mutation: vi.fn(),
}));

vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: mocks.guest,
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: vi.fn().mockImplementation(function () {
    return { setAuth: vi.fn(), query: mocks.query, mutation: mocks.mutation };
  }),
}));

import v1Routes from "../index.js";
import { gatedFeatureRefusal } from "../gated-feature-errors.js";

const PROJECT = "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const OTHER = "p2xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const BASE = `/api/v1/projects/${PROJECT}`;

type Handler = (args: Record<string, any>) => unknown;
let queries: Record<string, Handler>;
let mutations: Record<string, Handler>;

const nameOf = (value: unknown) => getFunctionName(value as never);
const calls = (mock: typeof mocks.mutation, name: string) =>
  mock.mock.calls.filter(([fn]) => nameOf(fn) === name).map(([, args]) => args);

function request(method: string, path: string, body?: unknown) {
  const app = new Hono();
  app.route("/api/v1", v1Routes);
  return app.request(`https://inspector.test${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer tok",
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}
const json = async (response: Response | Promise<Response>) =>
  (await (await response).json()) as Record<string, any>;
const climbDoc = (over: Record<string, unknown> = {}) => ({
  _id: "climb1",
  _creationTime: 1,
  projectId: PROJECT,
  suiteId: "suite1",
  state: "ready",
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CONVEX_URL", "https://convex.example.com");
  vi.stubEnv("CONVEX_HTTP_URL", "https://convex-http.example.com");
  mocks.guest.mockResolvedValue({ valid: false });
  queries = {};
  mutations = {};
  mocks.query.mockImplementation(async (fn, args) => {
    const handler = queries[nameOf(fn)];
    if (!handler) throw new Error(`unexpected query ${nameOf(fn)}`);
    return handler(args);
  });
  mocks.mutation.mockImplementation(async (fn, args) => {
    const handler = mutations[nameOf(fn)];
    if (!handler) throw new Error(`unexpected mutation ${nameOf(fn)}`);
    return handler(args);
  });
});

describe("climb routes", () => {
  it("starts a climb from a run and a server", async () => {
    mutations["climbs:start"] = () => "climb1";
    const targets = [
      { kind: "pass_rate" },
      { kind: "finding", findingId: "f1" },
    ];
    const response = await request("POST", `${BASE}/climbs`, {
      runId: "run1",
      serverId: "srv1",
      targets,
    });
    expect(response.status).toBe(201);
    expect(await json(response)).toEqual({ id: "climb1" });
    expect(calls(mocks.mutation, "climbs:start")).toEqual([
      { baselineRunId: "run1", projectId: PROJECT, serverId: "srv1", targets },
    ]);
    expect(
      (await request("POST", `${BASE}/climbs`, { runId: "run1" })).status,
    ).toBe(400);
  });

  it("answers a start with the client and models every round runs with", async () => {
    mutations["climbs:start"] = () => "climb1";
    const runContext = {
      hostConfigId: "host1",
      clientName: "MCPJam",
      models: ["model-a"],
      progressiveTools: "off",
    };
    queries["climbs:get"] = ({ climbId }) => ({
      climb: climbDoc({ _id: climbId, runContext }),
      baseline: {},
      rounds: [],
    });
    const response = await request("POST", `${BASE}/climbs`, {
      runId: "run1",
      serverId: "srv1",
    });
    expect(response.status).toBe(201);
    expect(await json(response)).toEqual({ id: "climb1", runContext });
  });

  it("returns a stored comparison without the private measurement plan", async () => {
    const stored: typeof measurement = {
      ...measurement,
      assessment: "insufficient_evidence",
      control: {
        ...measurement.parent,
        assessment: "insufficient_evidence",
        reasons: ["missing_goal_grade"],
        goal: { before: 1, after: null, delta: null },
        missingGoalCases: ["search"],
        delta: { passRate: 0, tokensPerTask: -200 },
        identicalCalls: { before: 2, after: 0 },
      },
    };
    queries["climbs:get"] = () => ({
      climb: climbDoc(),
      baseline: {},
      rounds: [{ _id: "r2", number: 2, measurement: stored, measurementPlan: { inventory: "internal" } }],
    });
    const read = await json(request("GET", `${BASE}/climbs/climb1`));
    expect(read.rounds).toEqual([{ id: "r2", number: 2, measurement: stored }]);
  });

  it("discovers scoped builds before the first climb", async () => {
    const previewTargets = [{ serverId: "one", buildId: "v1", catalogHash: "a".repeat(64) }];
    queries["climbs:listForProject"] = () => [];
    queries["climbs:discoverPreviewTargets"] = ({ projectId }) => {
      expect(projectId).toBe(PROJECT);
      return previewTargets;
    };
    expect(await json(request("GET", `${BASE}/climbs`))).toMatchObject({
      climbs: [],
      previewTargets,
    });
  });

  it("preserves legacy reads only for unsupported additions", async () => {
    queries["climbs:listForProject"] = () => [climbDoc()];
    queries["climbs:discoverPreviewTargets"] = () => {
      throw new Error("Could not find public function for 'climbs:discoverPreviewTargets'");
    };
    queries["climbs:get"] = ({ referenceProjectId }) => {
      if (referenceProjectId) throw new Error(
        "ArgumentValidationError: Object contains extra field `referenceProjectId` that is not in the validator.",
      );
      return { climb: climbDoc(), baseline: {}, rounds: [] };
    };
    expect(await json(request("GET", `${BASE}/climbs`))).toMatchObject({
      climbs: [{ id: "climb1" }],
    });
    expect(await json(request("GET", `${BASE}/climbs/climb1?mock=m1&launchVersion=1`))).toMatchObject({
      climb: { id: "climb1" },
    });
    expect(calls(mocks.query, "climbs:get")).toEqual([
      { climbId: "climb1", mockId: "m1", referenceProjectId: PROJECT },
      { climbId: "climb1", mockId: "m1" },
    ]);
  });

  it("does not retry a rejected project read without its scope", async () => {
    queries["climbs:get"] = () => {
      throw new Error("ArgumentValidationError: Invalid referenceProjectId");
    };
    expect((await request("GET", `${BASE}/climbs/climb1`)).ok).toBe(false);
    expect(calls(mocks.query, "climbs:get")).toHaveLength(1);
  });

  it("discovers scoped builds before the first climb", async () => {
    const previewTargets = [{ serverId: "one", buildId: "v1", catalogHash: "a".repeat(64) }];
    queries["climbs:listForProject"] = () => [];
    queries["climbs:discoverPreviewTargets"] = ({ projectId }) => {
      expect(projectId).toBe(PROJECT);
      return previewTargets;
    };
    expect(await json(request("GET", `${BASE}/climbs`))).toMatchObject({
      climbs: [],
      previewTargets,
    });
  });

  it("preserves legacy reads only for unsupported additions", async () => {
    queries["climbs:listForProject"] = () => [climbDoc()];
    queries["climbs:discoverPreviewTargets"] = () => {
      throw new Error("Could not find public function for 'climbs:discoverPreviewTargets'");
    };
    queries["climbs:get"] = ({ referenceProjectId }) => {
      if (referenceProjectId) throw new Error(
        "ArgumentValidationError: Object contains extra field `referenceProjectId` that is not in the validator.",
      );
      return { climb: climbDoc(), baseline: {}, rounds: [] };
    };
    expect(await json(request("GET", `${BASE}/climbs`))).toMatchObject({
      climbs: [{ id: "climb1" }],
    });
    expect(await json(request("GET", `${BASE}/climbs/climb1?mock=m1&launchVersion=1`))).toMatchObject({
      climb: { id: "climb1" },
    });
    expect(calls(mocks.query, "climbs:get")).toEqual([
      { climbId: "climb1", mockId: "m1", referenceProjectId: PROJECT },
      { climbId: "climb1", mockId: "m1" },
    ]);
  });

  it("does not retry a rejected project read without its scope", async () => {
    queries["climbs:get"] = () => {
      throw new Error("ArgumentValidationError: Invalid referenceProjectId");
    };
    expect((await request("GET", `${BASE}/climbs/climb1`)).ok).toBe(false);
    expect(calls(mocks.query, "climbs:get")).toHaveLength(1);
  });

  it("lists climbs and reads one with its rounds", async () => {
    queries["climbs:discoverPreviewTargets"] = () => [];
    queries["climbs:listForProject"] = () => [climbDoc()];
    queries["climbs:get"] = ({ referenceProjectId }) => ({
      climb: climbDoc(referenceProjectId === PROJECT ? { motivation: { findingId: "accepted" } } : {}),
      baseline: { pass_rate: { passed: 3 } },
      rounds: [
        {
          _id: "r1",
          _creationTime: 1,
          number: 0,
          kind: "baseline",
          pollAttempts: 4,
        },
      ],
    });
    expect(
      (await json(request("GET", `${BASE}/climbs`))).climbs[0],
    ).toMatchObject({ id: "climb1", state: "ready" });
    const read = await json(request("GET", `${BASE}/climbs/climb1`));
    expect(read.climb).toMatchObject({ id: "climb1", motivation: { findingId: "accepted" } });
    expect(read.baseline).toEqual({ pass_rate: { passed: 3 } });
    expect(read.rounds).toEqual([{ id: "r1", number: 0, kind: "baseline" }]);
    expect(calls(mocks.query, "climbs:get")).toEqual([{ climbId: "climb1", referenceProjectId: PROJECT }]);
  });

  it("reads a climb with the mock asked for and its sign-in", async () => {
    const mock = {
      id: "m1",
      name: "Acme Orders mock",
      headVersion: 3,
      signIn: {
        faultsOn: [],
        differsFromBaseline: false,
        yours: { state: "none", missingScopes: [] },
      },
    };
    queries["climbs:get"] = ({ mockId }) => ({
      climb: climbDoc(),
      baseline: {},
      rounds: [],
      mock: mockId ? mock : null,
    });
    expect(
      (await json(request("GET", `${BASE}/climbs/climb1?mock=m1&launchVersion=1`))).mock,
    ).toEqual(mock);
    expect(
      (await json(request("GET", `${BASE}/climbs/climb1`))).mock,
    ).toBeNull();
    expect(calls(mocks.query, "climbs:get")).toEqual([
      { climbId: "climb1", mockId: "m1", referenceProjectId: PROJECT },
      { climbId: "climb1", referenceProjectId: PROJECT },
    ]);
    expect((await request("GET", `${BASE}/climbs/climb1?mock=`)).status).toBe(
      400,
    );
  });

  it("refuses a mock that is not of the climb's server with the backend's message", async () => {
    queries["climbs:get"] = () => {
      throw new ConvexError({
        code: "CLIMB_MOCK_NOT_OF_SERVER",
        message:
          "A round runs on a mock of the climb's server in the same project.",
      });
    };
    const response = await request("GET", `${BASE}/climbs/climb1?mock=m9&launchVersion=1`);
    expect(response.status).toBe(400);
    expect(JSON.stringify(await json(response))).toContain(
      "CLIMB_MOCK_NOT_OF_SERVER",
    );
  });

  it("does not show a climb of another project", async () => {
    queries["climbs:get"] = () => ({
      climb: climbDoc({ projectId: OTHER }),
      baseline: {},
      rounds: [],
    });
    mutations["climbs:stop"] = () => null;
    expect((await request("GET", `${BASE}/climbs/climb1`)).status).toBe(404);
    expect((await request("POST", `${BASE}/climbs/climb1/stop`)).status).toBe(
      404,
    );
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it("stops a climb", async () => {
    queries["climbs:get"] = () => ({
      climb: climbDoc(),
      baseline: {},
      rounds: [],
    });
    mutations["climbs:stop"] = () => null;
    expect(await json(request("POST", `${BASE}/climbs/climb1/stop`))).toEqual({
      stopped: true,
    });
    expect(calls(mocks.mutation, "climbs:stop")).toEqual([
      { climbId: "climb1" },
    ]);
  });

  it("registers a round with the run it started", async () => {
    queries["climbs:get"] = () => ({
      climb: climbDoc(),
      baseline: {},
      rounds: [],
    });
    mutations["climbRounds:submit"] = () => ({ roundId: "r1", number: 1 });
    const body = {
      mockServerId: "m1",
      mockVersion: 3,
      runId: "run2",
      kind: "change",
      aimKey: "pass_rate",
      summary: "Clearer description",
    };
    const response = await request(
      "POST",
      `${BASE}/climbs/climb1/rounds`,
      body,
    );
    expect(response.status).toBe(201);
    expect(await json(response)).toEqual({ number: 1 });
    expect(calls(mocks.mutation, "climbRounds:submit")).toEqual([
      { climbId: "climb1", ...body },
    ]);
    expect(
      (
        await request("POST", `${BASE}/climbs/climb1/rounds`, {
          ...body,
          kind: "other",
        })
      ).status,
    ).toBe(400);
  });

  it("passes the backend's refusal of a round through with its message", async () => {
    queries["climbs:get"] = () => ({
      climb: climbDoc(),
      baseline: {},
      rounds: [],
    });
    const body = {
      mockServerId: "m1",
      mockVersion: 3,
      runId: "run2",
      kind: "change",
      aimKey: "pass_rate",
      summary: "x",
    };
    for (const code of ["CLIMB_BASELINE_REQUIRED", "CLIMB_ROUND_RUNNING"]) {
      mutations["climbRounds:submit"] = () => {
        throw new ConvexError({ code, message: `Refused: ${code}.` });
      };
      const response = await request(
        "POST",
        `${BASE}/climbs/climb1/rounds`,
        body,
      );
      expect(response.status).toBe(409);
      expect(JSON.stringify(await json(response))).toContain(
        `Refused: ${code}.`,
      );
    }
  });
});

describe("climb changes", () => {
  const listingJson = JSON.stringify({
    tools: [{ name: "search", description: "Searches." }],
  });
  const definitions: Record<number, object> = {
    1: {},
    2: { tools: { search: { title: "Search" } } },
    3: { tools: { search: { description: "Search docs by keyword." } } },
    4: { tools: { search: { description: "Search docs by keyword." } } },
  };
  const round = (
    number: number,
    against: string,
    over: Record<string, unknown> = {},
  ) => ({
    _id: `r${number}`,
    number,
    kind: number === 0 ? "baseline" : "change",
    status: "settled",
    runId: `run${number}`,
    againstRunId: against,
    mockServerId: "m1",
    mockVersion: number + 1,
    summary: `Round ${number}`,
    reasons: [],
    moves: [],
    ...over,
  });
  const setUp = (bestRunId: string) => {
    queries["climbs:get"] = () => ({
      climb: climbDoc({
        serverId: "srv1",
        bestRunId,
        runContext: { clientName: "Claude Code", models: ["claude-sonnet"] },
      }),
      baseline: {},
      rounds: [
        round(0, "runReal"),
        round(1, "run0", { verdict: "reverted", decidedBy: "rule" }),
        round(2, "run0", {
          verdict: "kept",
          decidedBy: "rule",
          summary: "Clearer search description",
        }),
      ],
    });
    queries["servers:getProjectServers"] = () => [
      { _id: "srv1", name: "docs" },
    ];
    queries["mockServers:getMock"] = ({ version }) => ({
      mockId: "m1",
      projectId: PROJECT,
      name: "docs (climb abc123)",
      baseServerId: "srv1",
      headVersion: 3,
      version,
      contentHash: `h${version}`,
      definitionJson: JSON.stringify(definitions[version]),
      discovery: { visibility: "project", listingJson },
      hasDiscovery: true,
    });
  };

  it("requests authorized skill observations only for opted-in round details", async () => {
    setUp("run2");
    queries["climbs:get"] = () => ({
      climb: climbDoc({ serverId: "srv1", bestRunId: "run2" }),
      baseline: {},
      rounds: [round(0, "real"), round(1, "run0", { liveSkillsEnabled: true })],
    });
    queries["climbs:roundSkillEvidence"] = () => roundSkills();
    const route = `${BASE}/climbs/climb1/changes?round=1`;
    const read = await json(request("GET", route));
    expect(read.skillEvidence).toMatchObject({
      attribution: "unverified",
      parent: { status: "changed", changedCases: ["search"] },
    });
    expect(calls(mocks.query, "climbs:roundSkillEvidence")).toEqual([{ climbId: "climb1", number: 1 }]);
    queries["climbs:roundSkillEvidence"] = () => null;
    expect((await json(request("GET", route))).skillEvidence).toBeNull();
    queries["climbs:roundSkillEvidence"] = () => {
      throw new ConvexError({ code: "NOT_FOUND", message: "Climb not found" });
    };
    expect((await request("GET", route)).status).toBe(404);
  });

  it("hands over what the best round's mock changes, with the real values", async () => {
    setUp("run2");
    const read = await json(request("GET", `${BASE}/climbs/climb1/changes`));
    expect(read).toMatchObject({
      view: "hand_over",
      climbId: "climb1",
      server: { id: "srv1", name: "docs" },
      mock: { id: "m1", name: "docs (climb abc123)" },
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
          instruction: 'Change the description of the tool "search".',
          now: "Searches.",
          to: "Search docs by keyword.",
        },
      ],
    });
    expect(read.prompt).toContain('Change the MCP server "docs"');
    expect(read.prompt).toContain("run with claude-sonnet on Claude Code");
    expect(read.prompt).toContain("`mcpjam cloud eval run --suite suite1`");
    expect(
      calls(mocks.query, "mockServers:getMock").map((args) => args.version),
    ).toEqual([1, 3]);
  });

  it("hands over nothing while round 0 is the best", async () => {
    setUp("run0");
    expect(
      await json(request("GET", `${BASE}/climbs/climb1/changes`)),
    ).toMatchObject({
      bestRound: null,
      toVersion: null,
      keptRounds: [],
      changes: [],
      prompt: "",
    });
  });

  it("reads what one round changed against the round it was measured with", async () => {
    setUp("run2");
    expect(
      await json(request("GET", `${BASE}/climbs/climb1/changes?round=1`)),
    ).toEqual({
      view: "round",
      climbId: "climb1",
      round: 1,
      against: 0,
      mock: { id: "m1", name: "docs (climb abc123)" },
      listing: "saved",
      fromVersion: 1,
      toVersion: 2,
      changes: [
        {
          target: "tool",
          name: "search",
          path: "tools.search.title",
          kind: "added",
          summary: 'Changed the title of "search"',
          after: "Search",
          afterFrom: "mock",
        },
      ],
    });
  });

  it("distinguishes a readable empty diff from an unavailable version", async () => {
    setUp("run2");
    queries["climbs:get"] = () => ({
      climb: climbDoc({ serverId: "srv1", bestRunId: "run2" }),
      baseline: {},
      rounds: [
        round(0, "real"),
        round(2, "run0", { verdict: "kept", decidedBy: "member" }),
        round(3, "run2"),
        round(4, "run2"),
      ],
    });
    const readVersion = queries["mockServers:getMock"];
    queries["mockServers:getMock"] = ({ version }) => {
      if (version === 5) throw new ConvexError({ code: "MOCK_VERSION_NOT_FOUND", message: "Missing private version" });
      return readVersion({ version });
    };
    const path = `${BASE}/climbs/climb1/changes`;
    const handover = await json(request("GET", path));
    expect(handover.prompt).toContain("A member selected round 2.");
    expect(handover.prompt).not.toContain("did better");
    expect(await json(request("GET", path + "?round=3"))).toMatchObject({ fromVersion: 3, toVersion: 4, changes: [] });
    const missing = await request("GET", path + "?round=4");
    expect(missing.status).toBe(404);
    const body = await missing.text();
    expect(body).toContain("NOT_FOUND");
    expect(body).toContain("Mock changes are unavailable.");
    expect(body).not.toMatch(/deleted|private version/);
  });

  it("does not disclose why a mock is unavailable", async () => {
    setUp("run2");
    queries["mockServers:getMock"] = () => {
      throw new ConvexError({ code: "MOCK_NOT_FOUND", message: "Private mock details" });
    };
    for (const path of ["changes", "changes?round=2"]) {
      const response = await request("GET", `${BASE}/climbs/climb1/${path}`);
      expect(response.status).toBe(404);
      const body = await response.text();
      expect(body).toContain("Mock changes are unavailable.");
      expect(body).not.toMatch(/deleted|Private mock details/);
    }
  });

  it("refuses a round the climb does not have, and another project's climb", async () => {
    setUp("run2");
    expect(
      (await request("GET", `${BASE}/climbs/climb1/changes?round=9`)).status,
    ).toBe(404);
    expect(
      (await request("GET", `${BASE}/climbs/climb1/changes?round=one`)).status,
    ).toBe(400);
    queries["climbs:get"] = () => ({
      climb: climbDoc({ projectId: OTHER }),
      baseline: {},
      rounds: [],
    });
    const denied = await request("GET", `${BASE}/climbs/climb1/changes`);
    expect(denied.status).toBe(404);
    expect(await denied.text()).not.toMatch(/mock|version|docs/i);
    expect(calls(mocks.query, "mockServers:getMock")).toEqual([]);
  });
});

describe("isolated launch", () => {
  it.each([
    ["CLIMB_JOURNEY_PINNED_TOOL_UNSUPPORTED", "Choose a Journey without a pinned tool-call step."],
    ["CLIMB_JOURNEY_ENVIRONMENT_UNSUPPORTED", "Choose a client without built-in tools."],
  ])("keeps the %s refusal actionable", async (code, message) => {
    const error = new ConvexError({ code, message });
    expect(gatedFeatureRefusal(error)).toMatchObject({ status: 400, message, details: { code } });
    mutations["climbs:start"] = () => { throw error; };
    const response = await request("POST", `${BASE}/climbs`, { runId: "run1", serverId: "srv1" });
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain(message);
  });

  const experiment = {
    version: 1, requestKey: "retry-1", baselineRunId: "real", parentRunId: "base",
    mockServerId: "mock", mockVersion: 4, kind: "change", aimKey: "pass_rate", summary: "Remove lookup",
    removals: [{ kind: "tool", name: "lookup" }],
  };
  const launch = { suiteId: "suite1", serverIds: ["mock"] };
  it.each(["", "&launchVersion=2"])("stops incompatible preflight before any launch %s", async version => {
    const url = `${BASE}/climbs/climb1?mock=m1${version}`;
    const response = await request("GET", url);
    expect(response.status).toBe(422);
    expect(await response.text()).toContain("Upgrade your MCPJam client");
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it("rejects a backend without support before opening the run", async () => {
    queries["climbs:get"] = () => ({ climb: climbDoc({baselineRunId: "real"}), rounds: [] });
    const response = await request("POST", `${BASE}/climbs/climb1/launch`, { experiment, launch });
    expect(response.status).toBe(422);
    expect(calls(mocks.query, "climbs:get")).toHaveLength(1);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it("never selects the trusted operation from an ordinary run field", async () => {
    const response = await request("POST", `${BASE}/eval-runs`, { ...launch, experiment });
    expect(response.status).toBe(400);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });
});
