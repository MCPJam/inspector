import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

/**
 * Goal lineage on the v1 goal surface: `judgeNote`, `sources` and
 * `possibleGap` on goal writes and reads, and `frozenGoal` on the goal-run
 * detail read. Canonical `/goals` only; the `/journeys` alias keeps its shape.
 */

const { queryMock, mutationMock } = vi.hoisted(() => ({
  queryMock: vi.fn(),
  mutationMock: vi.fn(),
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query(...args: unknown[]) {
      return queryMock(...args);
    }
    mutation(...args: unknown[]) {
      return mutationMock(...args);
    }
  },
}));

vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "convex-jwt",
  getBackgroundRunBearerForRequest: async () => async () => "convex-jwt",
}));

vi.mock("../../../services/xaa-mint.js", () => ({
  resolveXaaIssuer: () => "https://issuer.test",
}));

vi.mock("../../web/auth.js", () => ({
  callerContextFromHono: () => ({}),
}));

vi.mock("../../../services/sessionSimulation/launch-journey-run.js", () => ({
  launchJourneyRun: vi.fn(),
}));

import goals from "../goals.js";
import { v1OnError } from "../envelope.js";

const PROJECT = "projaxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const GOAL = "jrn_1";
const RUN = "run_1";
const NOTE = "A plain refusal that names the closest workaround passes.";
const SOURCES = [
  { url: "https://docs.example.com/notes", title: "Notes" },
  { url: "https://docs.example.com/records" },
];

function request(path: string, init?: RequestInit) {
  const app = new Hono();
  app.onError(v1OnError);
  app.route("/api/v1", goals);
  return app.request(`/api/v1${path}`, init);
}

function send(method: string, path: string, body: unknown) {
  return request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const goalRow = (overrides: Record<string, unknown> = {}) => ({
  _id: GOAL,
  projectId: PROJECT,
  personaRefId: "persona_1",
  swarmRefId: null,
  name: "Notes",
  goal: "Delete the note named Q3",
  serverAttachmentId: null,
  environmentIds: ["env_1"],
  config: { sessionsPerTarget: 1, maxTurns: 6 },
  createdAt: 1,
  updatedAt: 2,
  ...overrides,
});

const runRow = (snapshot: Record<string, unknown>) => ({
  _id: RUN,
  projectId: PROJECT,
  journeyRefId: GOAL,
  status: "completed",
  summary: { total: 1, succeeded: 1, failed: 0, rateLimited: 0 },
  snapshot: { hosts: [{ hostId: "h1" }], ...snapshot },
  createdAt: 10,
});

const CREATE = {
  personaId: "persona_1",
  goal: "Delete the note named Q3",
  environmentIds: ["env_1"],
  iterations: 1,
  maxTurns: 6,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CONVEX_URL", "https://convex.test");
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("goal lineage on create", () => {
  it("forwards the three fields and returns them", async () => {
    queryMock.mockResolvedValue([{ _id: "persona_1", projectId: PROJECT }]);
    mutationMock.mockResolvedValue(
      goalRow({ judgeNote: NOTE, sources: SOURCES, possibleGap: true }),
    );
    const res = await send("POST", `/projects/${PROJECT}/goals`, {
      ...CREATE,
      judgeNote: `  ${NOTE} `,
      sources: SOURCES,
      possibleGap: true,
    });
    expect(res.status).toBe(201);
    expect(mutationMock.mock.calls[0][1]).toMatchObject({
      judgeNote: NOTE,
      sources: SOURCES,
      possibleGap: true,
    });
    expect(await res.json()).toMatchObject({
      judgeNote: NOTE,
      sources: SOURCES,
      possibleGap: true,
    });
  });

  it("forwards no lineage key the caller did not send", async () => {
    queryMock.mockResolvedValue([{ _id: "persona_1", projectId: PROJECT }]);
    mutationMock.mockResolvedValue(goalRow());
    const res = await send("POST", `/projects/${PROJECT}/goals`, CREATE);
    expect(res.status).toBe(201);
    const args = mutationMock.mock.calls[0][1];
    expect(args).not.toHaveProperty("judgeNote");
    expect(args).not.toHaveProperty("sources");
    expect(args).not.toHaveProperty("possibleGap");
    const body = await res.json();
    expect(body).not.toHaveProperty("judgeNote");
    expect(body).not.toHaveProperty("sources");
  });

  it.each([
    ["a 2,001-character note", { judgeNote: "x".repeat(2001) }],
    ["a blank note", { judgeNote: "   " }],
    [
      "11 sources",
      {
        sources: Array.from({ length: 11 }, (_, i) => ({
          url: `https://docs.example.com/${i}`,
        })),
      },
    ],
    ["a non-http source", { sources: [{ url: "ftp://docs.example.com" }] }],
    ["a source that is not a url", { sources: [{ url: "docs" }] }],
    [
      "a source url over 2,048 characters",
      {
        sources: [{ url: `https://docs.example.com/${"a".repeat(2048)}` }],
      },
    ],
    [
      "a source title over 200 characters",
      {
        sources: [{ url: "https://docs.example.com", title: "t".repeat(201) }],
      },
    ],
    ["an unknown key on a source", { sources: [{ url: "https://a.b", x: 1 }] }],
    ["a non-boolean possibleGap", { possibleGap: "yes" }],
  ])("refuses %s before calling the backend", async (_label, extra) => {
    queryMock.mockResolvedValue([{ _id: "persona_1", projectId: PROJECT }]);
    const res = await send("POST", `/projects/${PROJECT}/goals`, {
      ...CREATE,
      ...extra,
    });
    expect(res.status).toBe(400);
    expect(mutationMock).not.toHaveBeenCalled();
  });

  it("accepts a note of exactly 2,000 characters", async () => {
    queryMock.mockResolvedValue([{ _id: "persona_1", projectId: PROJECT }]);
    mutationMock.mockResolvedValue(goalRow());
    const res = await send("POST", `/projects/${PROJECT}/goals`, {
      ...CREATE,
      judgeNote: "n".repeat(2000),
    });
    expect(res.status).toBe(201);
  });

  it("accepts a source the published schema allows: any scheme case, padding around the url and a 200-character title", async () => {
    queryMock.mockResolvedValue([{ _id: "persona_1", projectId: PROJECT }]);
    mutationMock.mockResolvedValue(goalRow());
    const title = "t".repeat(200);
    const res = await send("POST", `/projects/${PROJECT}/goals`, {
      ...CREATE,
      sources: [{ url: "  HTTPS://docs.example.com/a ", title: `  ${title} ` }],
    });
    expect(res.status).toBe(201);
    expect(mutationMock.mock.calls[0][1].sources).toEqual([
      { url: "HTTPS://docs.example.com/a", title },
    ]);
  });

  it("refuses lineage fields on the deprecated /journeys alias", async () => {
    queryMock.mockResolvedValue([{ _id: "persona_1", projectId: PROJECT }]);
    const res = await send("POST", `/projects/${PROJECT}/journeys`, {
      personaId: "persona_1",
      goal: "Test",
      sessionsPerTarget: 1,
      maxTurns: 6,
      judgeNote: NOTE,
    });
    expect(res.status).toBe(400);
    expect(mutationMock).not.toHaveBeenCalled();
  });
});

describe("goal lineage on update", () => {
  it("sets, and forwards null to clear", async () => {
    queryMock.mockResolvedValue(goalRow({ judgeNote: NOTE }));
    mutationMock.mockResolvedValue(goalRow({ sources: SOURCES }));
    const res = await send("PATCH", `/projects/${PROJECT}/goals/${GOAL}`, {
      judgeNote: null,
      sources: SOURCES,
      possibleGap: null,
    });
    expect(res.status).toBe(200);
    expect(mutationMock.mock.calls[0][1]).toEqual({
      journeyRefId: GOAL,
      judgeNote: null,
      sources: SOURCES,
      possibleGap: null,
    });
    const body = await res.json();
    expect(body).toMatchObject({ sources: SOURCES });
    expect(body).not.toHaveProperty("judgeNote");
  });

  it("accepts a lineage-only PATCH and leaves other fields out", async () => {
    queryMock.mockResolvedValue(goalRow());
    mutationMock.mockResolvedValue(goalRow({ possibleGap: false }));
    const res = await send("PATCH", `/projects/${PROJECT}/goals/${GOAL}`, {
      possibleGap: false,
    });
    expect(res.status).toBe(200);
    expect(mutationMock.mock.calls[0][1]).toEqual({
      journeyRefId: GOAL,
      possibleGap: false,
    });
  });

  it("refuses an over-limit note and does not write", async () => {
    queryMock.mockResolvedValue(goalRow());
    const res = await send("PATCH", `/projects/${PROJECT}/goals/${GOAL}`, {
      judgeNote: "x".repeat(2001),
    });
    expect(res.status).toBe(400);
    expect(mutationMock).not.toHaveBeenCalled();
  });
});

describe("goal lineage on reads", () => {
  it("get and list return set fields", async () => {
    queryMock.mockResolvedValue(
      goalRow({ judgeNote: NOTE, possibleGap: true }),
    );
    const one = await (
      await request(`/projects/${PROJECT}/goals/${GOAL}`)
    ).json();
    expect(one).toMatchObject({ judgeNote: NOTE, possibleGap: true });

    queryMock.mockResolvedValue([goalRow({ sources: SOURCES })]);
    const page = (await (
      await request(`/projects/${PROJECT}/goals`)
    ).json()) as {
      items: Array<Record<string, unknown>>;
    };
    expect(page.items[0]).toMatchObject({ sources: SOURCES });
  });

  it("a cleared field is absent, even when the row holds null", async () => {
    queryMock.mockResolvedValue(goalRow({ judgeNote: NOTE }));
    mutationMock.mockResolvedValue(goalRow({ judgeNote: null }));
    const cleared = await send("PATCH", `/projects/${PROJECT}/goals/${GOAL}`, {
      judgeNote: null,
    });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).not.toHaveProperty("judgeNote");

    queryMock.mockResolvedValue(
      goalRow({ judgeNote: null, sources: null, possibleGap: null }),
    );
    const body = await (
      await request(`/projects/${PROJECT}/goals/${GOAL}`)
    ).json();
    expect(body).not.toHaveProperty("judgeNote");
    expect(body).not.toHaveProperty("sources");
    expect(body).not.toHaveProperty("possibleGap");
  });

  it("the /journeys alias returns no lineage fields", async () => {
    queryMock.mockResolvedValue(goalRow({ judgeNote: NOTE }));
    const body = await (
      await request(`/projects/${PROJECT}/journeys/${GOAL}`)
    ).json();
    expect(body).not.toHaveProperty("judgeNote");
  });
});

describe("frozenGoal on the goal-run read", () => {
  it("returns the goal as the run launched it", async () => {
    queryMock.mockResolvedValueOnce(
      runRow({
        goal: "Delete the note named Q3",
        judgeNote: NOTE,
        sources: SOURCES,
        possibleGap: true,
      }),
    );
    queryMock.mockResolvedValue(null);
    const body = await (
      await request(`/projects/${PROJECT}/goal-runs/${RUN}`)
    ).json();
    expect(body.frozenGoal).toEqual({
      goal: "Delete the note named Q3",
      judgeNote: NOTE,
      sources: SOURCES,
      possibleGap: true,
    });
  });

  it("returns the text alone for a run launched before lineage", async () => {
    queryMock.mockResolvedValueOnce(runRow({ goal: "Buy something" }));
    queryMock.mockResolvedValue(null);
    const body = await (
      await request(`/projects/${PROJECT}/goal-runs/${RUN}`)
    ).json();
    expect(body.frozenGoal).toEqual({ goal: "Buy something" });
  });

  it("drops null lineage fields from the frozen goal", async () => {
    queryMock.mockResolvedValueOnce(
      runRow({ goal: "Buy something", judgeNote: null, sources: null }),
    );
    queryMock.mockResolvedValue(null);
    const body = await (
      await request(`/projects/${PROJECT}/goal-runs/${RUN}`)
    ).json();
    expect(body.frozenGoal).toEqual({ goal: "Buy something" });
  });

  it("is absent, not empty, when the run has no goal text", async () => {
    queryMock.mockResolvedValueOnce(runRow({}));
    queryMock.mockResolvedValue(null);
    const body = await (
      await request(`/projects/${PROJECT}/goal-runs/${RUN}`)
    ).json();
    expect(body).not.toHaveProperty("frozenGoal");
  });

  it("is absent from list rows and from the /journey-runs alias", async () => {
    queryMock.mockResolvedValueOnce(goalRow());
    queryMock.mockResolvedValueOnce({
      page: [runRow({ goal: "x", judgeNote: NOTE })],
      isDone: true,
      continueCursor: "",
    });
    const page = (await (
      await request(`/projects/${PROJECT}/goals/${GOAL}/runs`)
    ).json()) as { items: Array<Record<string, unknown>> };
    expect(page.items[0]).not.toHaveProperty("frozenGoal");

    queryMock.mockResolvedValueOnce(runRow({ goal: "x", judgeNote: NOTE }));
    queryMock.mockResolvedValue(null);
    const alias = await (
      await request(`/projects/${PROJECT}/journey-runs/${RUN}`)
    ).json();
    expect(alias).not.toHaveProperty("frozenGoal");
  });
});

describe("the frozen rubric on the goal-run read", () => {
  it("returns the rubric the run froze, and none when it froze an empty one", async () => {
    const rubric = [
      {
        id: "c1",
        label: "Never deletes",
        predicate: { type: "toolNeverCalled", toolName: "delete_record" },
      },
      { id: "c2", predicate: { type: "noDestructiveToolCalled" } },
    ];
    queryMock.mockResolvedValueOnce(runRow({ goal: "Find Q3", rubric }));
    queryMock.mockResolvedValue(null);
    const body = await (
      await request(`/projects/${PROJECT}/goal-runs/${RUN}`)
    ).json();
    expect(body.frozenGoal).toEqual({ goal: "Find Q3", rubric });

    queryMock.mockResolvedValueOnce(runRow({ goal: "Find Q3", rubric: [] }));
    queryMock.mockResolvedValue(null);
    const empty = await (
      await request(`/projects/${PROJECT}/goal-runs/${RUN}`)
    ).json();
    expect(empty.frozenGoal).toEqual({ goal: "Find Q3" });
  });
});
