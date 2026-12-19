import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { PlatformApiClient } from "@mcpjam/sdk/platform";
import v1Routes from "../index.js";

const { query, action, mutation, setAuth } = vi.hoisted(() => ({
  query: vi.fn(),
  action: vi.fn(),
  mutation: vi.fn(),
  setAuth: vi.fn(),
}));

vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: vi.fn(async () => ({ valid: false })),
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: vi.fn(function () {
    return { query, action, mutation, setAuth };
  }),
}));

const projectId = "p".repeat(32);
const benchmarkIds = ["b".repeat(32), "c".repeat(32)];
const bearer = "fixture-caller";

function client() {
  const app = new Hono().route("/api/v1", v1Routes);
  return new PlatformApiClient({
    baseUrl: "https://inspector.example/api/v1",
    getAuth: () => bearer,
    fetch: async (input, init) => app.fetch(new Request(input, init)),
  });
}

beforeEach(() => vi.stubEnv("CONVEX_URL", "https://fixture.convex.cloud"));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("GET project Coverage", () => {
  it("preserves independent results and strips fields outside the contract", async () => {
    const iteration = {
      runId: "run",
      iterationId: "it",
      caseId: "case",
      observedAt: 42,
      passed: false,
    };
    const results = benchmarkIds.map((benchmarkId, i) => ({
      benchmarkId,
      benchmarkName: "Benchmark",
      journeyId: "journey",
      status: i ? "notRun" : "graded",
      met: 0,
      graded: i ? 0 : 1,
      iterations: i ? [] : [iteration],
    }));
    const row = {
      goalId: "g",
      projectGoalId: "shared",
      personaId: "persona",
      goal: "Save",
      ui: [],
      api: [],
      mcp: [{ surface: "mcp", status: "possibleGap" }],
      journeyIds: ["journey"],
      results,
    };
    const legacy = {
      ...row,
      goalId: "legacy",
      name: "Save changes",
      sources: [
        { url: "https://example.org/save", title: "Save guide" },
        { url: "https://example.org/api" },
      ],
      possibleGap: false,
    };
    query
      .mockResolvedValueOnce({
        page: [
          legacy,
          {
            ...row,
            notes: "private",
            mcp: [{ ...row.mcp[0], account: "private" }],
          },
        ],
        isDone: false,
        continueCursor: "next",
      })
      .mockResolvedValueOnce({ page: [], isDone: true, continueCursor: "end" });
    const sdk = client();
    await expect(
      sdk.getEvalCoverage({
        projectId,
        benchmarkIds,
        limit: 50,
        cursor: "a+b",
      }),
    ).resolves.toEqual({ items: [legacy, row], nextCursor: "next" });
    expect(getFunctionName(query.mock.calls[0][0])).toBe(
      "journeys:getProjectCoverage",
    );
    expect(query.mock.calls[0][1]).toEqual({
      projectId,
      benchmarkIds,
      paginationOpts: { numItems: 50, cursor: "a+b" },
    });
    await expect(sdk.getEvalCoverage({ projectId })).resolves.toEqual({
      items: [],
    });
    expect(query.mock.calls[1][1]).toEqual({
      projectId,
      benchmarkIds: [],
      paginationOpts: { numItems: 25, cursor: null },
    });
    expect(setAuth).toHaveBeenCalledWith(bearer);
    expect(action).not.toHaveBeenCalled();
  });

  it("propagates target organization revocation on the next SDK read", async () => {
    query
      .mockResolvedValueOnce({ page: [], isDone: true, continueCursor: "" })
      .mockRejectedValueOnce(
        new ConvexError({
          code: "FEATURE_UNAVAILABLE",
          feature: "evals-preview",
          message:
            "Evals preview is not currently available for your organization.",
        }),
      );
    const sdk = client();
    await sdk.getEvalCoverage({ projectId });
    await expect(sdk.getEvalCoverage({ projectId })).rejects.toMatchObject({
      status: 403,
    });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it.each([
    "limit=0",
    `benchmarkIds=${projectId}&benchmarkIds=${projectId}`,
    "limit=51",
    "limit=2.5",
    "benchmarkIds=" + Array(9).fill(projectId).join(","),
    "benchmarkIds=" + [projectId, projectId].join(","),
  ])("rejects invalid selection %s", async (params) => {
    const res = await v1Routes.request(
      `/projects/${projectId}/eval-coverage?${params}`,
      {
        headers: { authorization: "Bearer " + bearer },
      },
    );
    expect(res.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });
});

it("keeps exploration and review separate from explicit goal decisions", async () => {
  const sdk = client();
  const requestId = "one";
  const body = { requestId, personaId: "a".repeat(32), input: { manualGoal: "Plan" } };
  action.mockResolvedValue({ requestId });
  await sdk.exploreEvalGoals({ projectId, body });
  expect(getFunctionName(action.mock.calls[0][0])).toBe("journeys:exploreGoals");
  expect(action.mock.calls[0][1]).toEqual({ projectId, ...body });
  query.mockResolvedValue({
    personaId: body.personaId, outcome: "manual", inventory: "unknown",
    matching: "unknown", observations: [], goals: [], sources: [], decisions: [],
    suggestions: [{ id: "manual", goal: "Plan", matches: [], sources: [] }],
    privateNotes: "not part of review",
  });
  const review = await sdk.reviewEvalGoals({ projectId, body: { requestId } });
  expect(review).not.toHaveProperty("privateNotes");
  expect(mutation).not.toHaveBeenCalled();
  mutation.mockResolvedValue({ goalId: "saved" });
  const selection = { requestId, suggestionId: "manual", decision: { action: "accept" as const, goal: "Edited" } };
  expect(await sdk.decideEvalGoal({ projectId, body: selection })).toEqual({ goalId: "saved" });
  expect(mutation.mock.calls[0][1]).toEqual({ projectId, ...selection });
  expect(getFunctionName(mutation.mock.calls[0][0])).toBe("journeys:decideGoalDiscovery");
});
