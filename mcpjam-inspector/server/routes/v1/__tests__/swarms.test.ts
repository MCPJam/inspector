import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  getConvexBearerForRequest: async () => "token",
}));
import swarms from "../swarms.js";
import { v1OnError } from "../envelope.js";
const row = {
  _id: "s",
  projectId: "p",
  name: "Swarm",
  description: null,
  environmentIds: [],
  config: { sessionsPerTarget: 1, maxTurns: 6, setupWrites: true },
  createdAt: 0,
  updatedAt: 0,
};
function patch(body: unknown) {
  const app = new Hono();
  app.onError(v1OnError);
  app.route("/api/v1", swarms);
  return app.request("/api/v1/projects/p/swarms/s", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CONVEX_URL", "https://test.convex.cloud");
  queryMock.mockResolvedValue(row);
  mutationMock.mockResolvedValue(row);
});
afterEach(() => vi.unstubAllEnvs());

describe("swarm execution config PATCH", () => {
  it.each([
    { setupWrites: true },
    { setupWrites: false },
    { sessionsPerTarget: 2 },
    { maxTurns: 4 },
    { setupWrites: false, maxTurns: 4 },
  ])("rejects incomplete config %j before a write", async (body) => {
    expect((await patch(body)).status).toBe(400);
    expect(mutationMock).not.toHaveBeenCalled();
  });
  it.each([true, false])(
    "forwards the pair and explicit setupWrites=%s",
    async (setupWrites) => {
      const config = { sessionsPerTarget: 2, maxTurns: 4, setupWrites };
      expect((await patch(config)).status).toBe(200);
      expect(mutationMock).toHaveBeenCalledWith("swarms:updateSwarm", {
        swarmRefId: "s",
        config,
      });
    },
  );
  it("omits setupWrites when replacing the pair without it", async () => {
    const config = { sessionsPerTarget: 2, maxTurns: 4 };
    expect((await patch(config)).status).toBe(200);
    expect(mutationMock).toHaveBeenCalledWith("swarms:updateSwarm", {
      swarmRefId: "s",
      config,
    });
  });
});

describe("swarm name length limits", () => {
  function post(body: unknown) {
    const app = new Hono();
    app.onError(v1OnError);
    app.route("/api/v1", swarms);
    return app.request("/api/v1/projects/p/swarms", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("accepts 120 characters and rejects 121 with a field-naming error on create and update", async () => {
    const okCreate = await post({
      name: "a".repeat(120),
      iterations: 1,
      maxTurns: 4,
    });
    expect(okCreate.status).toBe(201);

    mutationMock.mockClear();
    const badCreate = await post({
      name: "a".repeat(121),
      iterations: 1,
      maxTurns: 4,
    });
    expect(badCreate.status).toBe(400);
    expect(await badCreate.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "name: must be at most 120 characters",
    });
    expect(mutationMock).not.toHaveBeenCalled();

    const okPatch = await patch({ name: "b".repeat(120) });
    expect(okPatch.status).toBe(200);

    mutationMock.mockClear();
    const badPatch = await patch({ name: "b".repeat(121) });
    expect(badPatch.status).toBe(400);
    expect(await badPatch.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "name: must be at most 120 characters",
    });
    expect(mutationMock).not.toHaveBeenCalled();
  });

  it("enforces 1-5 iterations/sessionsPerTarget, 1-20 maxTurns, and 1-10 environmentIds", async () => {
    const tenEnvs = Array.from({ length: 10 }, (_, i) => `env_${i + 1}`);
    const elevenEnvs = [...tenEnvs, "env_11"];

    expect(
      (
        await post({
          name: "valid-swarm",
          iterations: 5,
          maxTurns: 20,
          environmentIds: tenEnvs,
        })
      ).status,
    ).toBe(201);

    // Swarms with no default environments remain valid.
    expect(
      (
        await post({
          name: "no-default-envs",
          iterations: 1,
          maxTurns: 10,
        })
      ).status,
    ).toBe(201);

    for (const [body, expectedMessage] of [
      [
        { name: "s", iterations: 6, maxTurns: 20 },
        "iterations: must be an integer between 1 and 5",
      ],
      [
        { name: "s", sessionsPerTarget: 6, maxTurns: 20 },
        "sessionsPerTarget: must be an integer between 1 and 5",
      ],
      [
        { name: "s", iterations: 5, maxTurns: 21 },
        "maxTurns: must be an integer between 1 and 20",
      ],
      [
        { name: "s", iterations: 5, maxTurns: 20, environmentIds: elevenEnvs },
        "environmentIds: must contain between 1 and 10 environment IDs",
      ],
    ] as const) {
      mutationMock.mockClear();
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        message: expectedMessage,
      });
      expect(mutationMock).not.toHaveBeenCalled();
    }

    expect(
      (await patch({ iterations: 5, maxTurns: 20, environmentIds: tenEnvs }))
        .status,
    ).toBe(200);

    for (const [body, expectedMessage] of [
      [
        { iterations: 6, maxTurns: 20 },
        "iterations: must be an integer between 1 and 5",
      ],
      [
        { sessionsPerTarget: 6, maxTurns: 20 },
        "sessionsPerTarget: must be an integer between 1 and 5",
      ],
      [
        { iterations: 5, maxTurns: 21 },
        "maxTurns: must be an integer between 1 and 20",
      ],
      [
        { environmentIds: elevenEnvs },
        "environmentIds: must contain between 1 and 10 environment IDs",
      ],
    ] as const) {
      mutationMock.mockClear();
      const res = await patch(body);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        message: expectedMessage,
      });
      expect(mutationMock).not.toHaveBeenCalled();
    }
  });
});
