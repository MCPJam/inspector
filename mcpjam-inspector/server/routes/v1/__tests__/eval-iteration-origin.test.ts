import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { PlatformApiClient } from "@mcpjam/sdk/platform";
import v1Routes from "../index.js";

const { query, action, setAuth } = vi.hoisted(() => ({
  query: vi.fn(),
  action: vi.fn(),
  setAuth: vi.fn(),
}));

vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: vi.fn(async () => ({ valid: false })),
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: vi.fn().mockImplementation(function () {
    return { query, action, setAuth };
  }),
}));

const ids = {
  projectId: "p".repeat(32),
  runId: "r".repeat(32),
  iterationId: "i".repeat(32),
};
const saved = {
  sourceSessionId: "source-session",
  journeyRunId: "goal-run",
  personaName: "Original persona",
  goal: "Original goal",
};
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

describe("GET eval iteration origin", () => {
  it("maps the verified origin over v1 to the SDK without loading a trace", async () => {
    query.mockResolvedValue({ ...saved, messages: ["private evidence"] });
    await expect(client().getEvalIterationOrigin(ids)).resolves.toEqual({
      origin: {
        sourceSessionId: saved.sourceSessionId,
        goalRunId: saved.journeyRunId,
        personaName: saved.personaName,
        goal: saved.goal,
      },
    });
    expect(setAuth).toHaveBeenCalledWith(bearer);
    expect(query).toHaveBeenCalledTimes(1);
    expect(getFunctionName(query.mock.calls[0][0])).toBe(
      "testSuites:getPublicEvalIterationOrigin"
    );
    expect(query.mock.calls[0][1]).toEqual(ids);
    expect(action).not.toHaveBeenCalled();
  });

  it("returns null when the caller cannot read a verified source", async () => {
    query.mockResolvedValue(null);
    await expect(client().getEvalIterationOrigin(ids)).resolves.toEqual({
      origin: null,
    });
    expect(action).not.toHaveBeenCalled();
  });

  it("keeps the target preview denial as a 403", async () => {
    query.mockRejectedValue(new ConvexError({
      code: "FEATURE_UNAVAILABLE",
      feature: "evals-preview",
      message: "Evals preview is not currently available for your organization.",
    }));
    await expect(client().getEvalIterationOrigin(ids)).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
  });

  it("returns 404 for an unauthorized iteration or invalid ID", async () => {
    query.mockRejectedValue(new ConvexError({
      code: "NOT_FOUND",
      message: "Iteration not found",
    }));
    await expect(client().getEvalIterationOrigin(ids)).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    query.mockClear();
    await expect(
      client().getEvalIterationOrigin({ ...ids, iterationId: "invalid" })
    ).rejects.toMatchObject({ status: 404 });
    expect(query).not.toHaveBeenCalled();
  });
});
