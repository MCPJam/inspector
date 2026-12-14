import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { ConvexError } from "convex/values";

/**
 * `POST /projects/:projectId/swarm-runs/:swarmRunId/judge`: how a request
 * reaches `swarmRegrade:requestSwarmRunJudge`, and how its answer and every
 * refusal become v1 responses.
 */

const mocks = vi.hoisted(() => ({ query: vi.fn(), mutation: vi.fn() }));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query(...args: unknown[]) {
      return mocks.query(...args);
    }
    mutation(...args: unknown[]) {
      return mocks.mutation(...args);
    }
  },
}));

vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "convex-jwt",
}));

import swarmRunJudge from "../swarm-run-judge.js";
import { v1OnError } from "../envelope.js";

const PROJECT = "projaxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const PATH = `/api/v1/projects/${PROJECT}/swarm-runs/sr_1/judge`;
const MODEL = "anthropic/claude-sonnet-4.5";

function post(body?: unknown, raw?: string) {
  const app = new Hono();
  app.onError(v1OnError);
  app.route("/api/v1", swarmRunJudge);
  return app.request(PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    ...(raw !== undefined
      ? { body: raw }
      : body === undefined
        ? {}
        : { body: JSON.stringify(body) }),
  });
}

function sent() {
  expect(mocks.mutation).toHaveBeenCalledTimes(1);
  const [name, args] = mocks.mutation.mock.calls[0]!;
  expect(name).toBe("swarmRegrade:requestSwarmRunJudge");
  return args;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CONVEX_URL = "https://convex.example.com";
  mocks.mutation.mockResolvedValue({ swarmRunId: "sr_1" });
  mocks.query.mockResolvedValue({ swarmRunId: "sr_1" });
});

describe("POST /projects/:projectId/swarm-runs/:swarmRunId/judge", () => {
  it("with no body, asks for every session without a verdict", async () => {
    const res = await post();

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({
      swarmRunId: "sr_1",
      projectId: PROJECT,
      status: "pending",
    });
    expect(sent()).toEqual({ projectId: PROJECT, swarmRunId: "sr_1" });
  });

  it("passes named sessions and a judge, and returns the sessions skipped", async () => {
    const skipped = [{ sessionId: "s2", reason: "has_verdict" }];
    mocks.mutation.mockResolvedValue({ swarmRunId: "sr_1", skipped });

    const res = await post({ sessionIds: ["s1", "s2"], model: MODEL });

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({
      swarmRunId: "sr_1",
      projectId: PROJECT,
      status: "pending",
      skipped,
    });
    expect(sent()).toEqual({
      projectId: PROJECT,
      swarmRunId: "sr_1",
      sessionIds: ["s1", "s2"],
      judgeModel: MODEL,
    });
  });

  it("names the judge model from a selection sent alone", async () => {
    const modelSelection = {
      modelId: MODEL,
      source: "hosted",
      fallback: { provider: "none", model: "none" },
    };
    await post({ modelSelection });
    expect(sent()).toMatchObject({
      judgeModel: MODEL,
      judgeSelection: modelSelection,
    });
  });

  it.each([
    ["alone", undefined],
    ["with a prefixed model", `mcpjam/${MODEL}`],
    ["with a bare model", MODEL],
  ])(
    "queues a hosted selection named mcpjam/<vendor>/<model> %s under its catalog id",
    async (_label, model) => {
      const fallback = { provider: "none", model: "none" };
      const res = await post({
        ...(model ? { model } : {}),
        modelSelection: {
          modelId: `mcpjam/${MODEL}`,
          source: "hosted",
          fallback,
        },
      });
      expect(res.status).toBe(202);
      expect(sent()).toMatchObject({
        judgeModel: MODEL,
        judgeSelection: { modelId: MODEL, source: "hosted", fallback },
      });
    },
  );

  it.each([
    ["a body that is not JSON", undefined, "{"],
    ["an unknown field", { force: true }, undefined],
    ["an empty session list", { sessionIds: [] }, undefined],
    [
      "more than 200 sessions",
      { sessionIds: Array.from({ length: 201 }, (_, i) => `s${i}`) },
      undefined,
    ],
    ["a blank model", { model: " " }, undefined],
    [
      "a selection naming another model",
      {
        model: MODEL,
        modelSelection: {
          modelId: "openai/gpt-5.4",
          source: "hosted",
          fallback: { provider: "none", model: "none" },
        },
      },
      undefined,
    ],
  ])("refuses %s before calling the backend", async (_label, body, raw) => {
    const res = await post(body, raw);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it.each([
    ["the kill switch", "FEATURE_UNAVAILABLE", 403, "FORBIDDEN"],
    ["a guest", "SIGN_IN_REQUIRED", 401, "UNAUTHORIZED"],
    ["an ineligible judge", "VALIDATION", 400, "VALIDATION_ERROR"],
    ["a session outside the run", "NOT_FOUND", 404, "NOT_FOUND"],
    ["a run with no launcher", "CONFLICT", 409, "CONFLICT"],
    ["a suspended launcher", "account_suspended", 403, "FORBIDDEN"],
    ["the spend limits", "billing_limit_reached", 429, "RATE_LIMITED"],
  ])(
    "answers the backend's refusal of %s",
    async (_label, code, status, publicCode) => {
      mocks.mutation.mockRejectedValue(
        new ConvexError({ code, message: "Refused for a reason." }),
      );
      const res = await post();
      expect(res.status).toBe(status);
      expect(await res.json()).toMatchObject({ code: publicCode });
    },
  );

  it("answers a masked refusal 404 when the caller cannot read the swarm run", async () => {
    mocks.mutation.mockRejectedValue(new Error("Server Error"));
    mocks.query.mockResolvedValue(null);
    const res = await post();
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.query).toHaveBeenCalledWith("swarmRuns:getSwarmRun", {
      projectId: PROJECT,
      swarmRunId: "sr_1",
    });
  });

  it("keeps a masked failure 500 when the caller can read the swarm run", async () => {
    mocks.mutation.mockRejectedValue(new Error("Server Error"));
    const res = await post();
    expect(res.status).toBe(500);
  });
});
