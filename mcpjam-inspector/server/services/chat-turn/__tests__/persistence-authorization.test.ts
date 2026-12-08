import type { InternalExecutionTarget } from "../../../../shared/execution-target.js";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "hono";
const state = vi.hoisted(() => ({
  hosted: true,
  service: true,
  revoked: false,
  rebound: false,
  reassigned: false,
  getBearer: vi.fn(async () => "current-delegation"),
  prepare: vi.fn(),
  revalidate: vi.fn(),
  resolveAgent: vi.fn(),
}));
vi.mock("../../agent-registration-caller.js", () => ({
  resolveAgentRegistrationCaller: state.resolveAgent,
}));
vi.mock("../../../config.js", () => ({
  get HOSTED_MODE() {
    return state.hosted;
  },
}));
vi.mock("../../service-credential.js", () => ({
  hasServiceCredential: () => state.service,
}));
vi.mock("../../../utils/v1-convex-token.js", () => ({
  getBackgroundRunBearerForRequest: async (...args: unknown[]) =>
    (await state.prepare(...args)) ?? state.getBearer,
}));
vi.mock("../../../middleware/bearer-auth.js", () => ({
  bearerAuthMiddleware: async (c: Context, next: () => Promise<void>) => {
    state.revalidate();
    expect(c.get("workosApiKeyValidation")).toBeUndefined();
    expect(c.get("workosApiKeyBinding")).toBeUndefined();
    if (state.revoked) return c.json({ error: "revoked" }, 401);
    if (state.rebound) c.set("mcpjamOrganizationId", "other-org");
    if (state.reassigned) c.set("workosUserId", "other-actor");
    await next();
  },
}));
import { prepareBackgroundRequestAuthorization, preparePersistenceAuthorization } from "../persistence-authorization.js";

const AGENT_CLAIMS = {
  registrationId: "agent_reg_1",
  userId: "actor",
  workosOrganizationId: "org_workos_1",
};
const agentResolves = (overrides: Record<string, unknown> = {}) =>
  state.resolveAgent.mockResolvedValue({
    ok: true,
    registrationId: "agent_reg_1",
    workosUserId: "actor",
    mcpjamUserId: "user_doc",
    mcpjamOrganizationId: "original-org",
    ...overrides,
  });

async function prepare(
  method:
    | "authkit_jwt"
    | "workos_api_key"
    | "workos_agent"
    | "unverified_passthrough" = "authkit_jwt",
  executionTarget: InternalExecutionTarget = { kind: "host", hostId: "host" },
  history = true,
) {
  let authorization: Awaited<
    ReturnType<typeof preparePersistenceAuthorization>
  >;
  const app = new Hono().get("/", async (c) => {
    c.set("authMethod", method);
    c.set("workosUserId", "actor");
    c.set("mcpjamOrganizationId", "original-org");
    c.set("workosApiKeyValidation", { old: true });
    c.set("workosApiKeyBinding", { old: true });
    if (method === "workos_agent") c.set("workosAgentClaims", AGENT_CLAIMS);
    authorization = await preparePersistenceAuthorization(c, {
      projectId: "project",
      executionTarget,
      chatSessionId: history ? "chat" : undefined,
    });
    return c.json({ ok: true });
  });
  expect((await app.request("/")).status).toBe(200);
  return authorization;
}
beforeEach(() => {
  vi.clearAllMocks();
  state.hosted = state.service = true;
  state.revoked = state.rebound = state.reassigned = false;
});

it("captures verified background authority before execution and resolves it only for persistence", async () => {
  const authorization = await prepare();
  expect(state.prepare).toHaveBeenCalledWith(expect.anything(), "project", {
    requireFreshSessionOnUse: true, allowOriginalBearerOnMintFailure: true,
    run: { kind: "chat_turn" },
  });
  expect(state.getBearer).not.toHaveBeenCalled();
  expect(await authorization!()).toBe("Bearer current-delegation");
  expect(state.revalidate).not.toHaveBeenCalled();
});
it.each(["revoked", "rebound", "reassigned"] as const)(
  "refuses a %s original API key before using delegation",
  async (reason) => {
    const authorization = await prepare("workos_api_key");
    state[reason] = true;
    await expect(authorization!()).rejects.toMatchObject({ status: 403 });
    expect(state.revalidate).toHaveBeenCalledOnce();
    expect(state.getBearer).not.toHaveBeenCalled();
  },
);
it("revalidates the original API key and organization without changing its authority", async () => {
  const authorization = await prepare("workos_api_key");
  expect(await authorization!()).toBe("Bearer current-delegation");
  expect(state.revalidate).toHaveBeenCalledOnce();
});
it.each(["native", "unconfigured"])(
  "preserves %s installations without requiring new delegation credentials",
  async (kind) => {
    if (kind === "native") state.hosted = false;
    else state.service = false;
    expect(await prepare()).toBeUndefined();
    expect(state.prepare).not.toHaveBeenCalled();
  },
);

it("leaves Convex-verified passthrough credentials on their existing path", async () => {
  expect(await prepare("unverified_passthrough")).toBeUndefined();
  expect(state.prepare).not.toHaveBeenCalled();
});

it("uses the canonical scenario target even without a legacy scenarioId", async () => {
  expect(
    await prepare("authkit_jwt", { kind: "scenario", scenarioId: "scenario" }),
  ).toBeUndefined();
  expect(state.prepare).not.toHaveBeenCalled();
});
it("does not request delegation for a turn with no history identity", async () => {
  expect(
    await prepare("authkit_jwt", { kind: "host", hostId: "host" }, false),
  ).toBeUndefined();
  expect(state.prepare).not.toHaveBeenCalled();
});

it("deduplicates concurrent bearer reads while revalidating every subsequent operation", async () => {
  const authorization = (await prepare("workos_api_key"))!;
  await Promise.all(Array.from({ length: 5 }, () => authorization()));
  expect(state.revalidate).toHaveBeenCalledOnce();
  expect(state.prepare).toHaveBeenCalledOnce();
  state.revoked = true;
  await expect(authorization()).rejects.toMatchObject({ status: 403 });
  expect(state.revalidate).toHaveBeenCalledTimes(2);
});

it("defers optional operation delegation until it is actually used", async () => {
  let resolve: (() => Promise<string>) | undefined;
  const app = new Hono().get("/", async (c) => {
    c.set("authMethod", "authkit_jwt");
    c.set("workosUserId", "actor");
    c.set("mcpjamOrganizationId", "original-org");
    resolve = await prepareBackgroundRequestAuthorization(c, "project", {
      lazy: true,
      run: "chat_turn",
    });
    return c.json({ ok: true });
  });
  expect((await app.request("/")).status).toBe(200);
  expect(state.prepare).not.toHaveBeenCalled();
  expect(await resolve!()).toBe("Bearer current-delegation");
  expect(state.prepare).toHaveBeenCalledOnce();
});

it("rechecks an agent from its original claims, not its short-lived token", async () => {
  agentResolves();
  const authorization = await prepare("workos_agent");
  expect(await authorization!()).toBe("Bearer current-delegation");
  expect(state.resolveAgent).toHaveBeenCalledWith(AGENT_CLAIMS);
  expect(state.revalidate).not.toHaveBeenCalled();
});

it.each([
  ["no longer resolves", () => state.resolveAgent.mockResolvedValue({ ok: false, reason: "AGENT_USER_UNKNOWN" })],
  ["resolves to another organization", () => agentResolves({ mcpjamOrganizationId: "other-org" })],
  ["resolves to another user", () => agentResolves({ workosUserId: "other-actor" })],
])("refuses an agent whose user %s before using delegation", async (_case, arrange) => {
  const authorization = await prepare("workos_agent");
  arrange();
  await expect(authorization!()).rejects.toMatchObject({ status: 403 });
  expect(state.getBearer).not.toHaveBeenCalled();
});

it("ends the turn's background grant when released, and only one it made", async () => {
  const { bindRelease, releaseRunBearer } = await import("../../run-tokens.js");
  const end = vi.fn(async () => {});
  state.getBearer = bindRelease(
    vi.fn(async () => "grant-token"),
    end,
  );
  try {
    const authorization = await prepare();
    expect(await authorization!()).toBe("Bearer grant-token");
    await releaseRunBearer(authorization);
    expect(end).toHaveBeenCalledOnce();

    state.prepare.mockImplementationOnce(() => {
      throw new Error("refused");
    });
    let lazy: (() => Promise<string>) | undefined;
    const app = new Hono().get("/", async (c) => {
      c.set("authMethod", "authkit_jwt");
      lazy = await prepareBackgroundRequestAuthorization(c, "project", {
        lazy: true,
        run: "plugin_operation",
      });
      return c.json({ ok: true });
    });
    await app.request("/");
    await releaseRunBearer(lazy);
    expect(end).toHaveBeenCalledOnce();
  } finally {
    state.getBearer = vi.fn(async () => "current-delegation");
  }
});

describe("a grant that arrives after the 20 s wait for it", () => {
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  const end = vi.fn(async () => {});
  let arrive: () => void;
  beforeEach(async () => {
    const { bindRelease } = await import("../../run-tokens.js");
    state.prepare.mockReset(); // Drops an earlier test's unused answer.
    state.prepare.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          arrive = () => resolve(bindRelease(async () => "late-grant", end));
        }),
    );
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
      ms === 20_000
        ? AbortSignal.abort(new Error("timed out"))
        : realTimeout(ms),
    );
  });
  afterEach(() => vi.restoreAllMocks());

  const request = async (lazy: boolean) => {
    const seen: { authorization?: () => Promise<string>; error?: unknown } = {};
    const app = new Hono().get("/", async (c) => {
      c.set("authMethod", "authkit_jwt");
      try {
        seen.authorization = await prepareBackgroundRequestAuthorization(
          c,
          "project",
          { lazy, run: "chat_turn" },
        );
      } catch (error) {
        seen.error = error;
      }
      return c.json({ ok: true });
    });
    await app.request("/");
    return seen;
  };

  it("ends it when the turn's setup gave up waiting", async () => {
    const { error } = await request(false);
    expect(error).toMatchObject({ message: "timed out" });
    arrive();
    await vi.waitFor(() => expect(end).toHaveBeenCalledOnce());
  });

  it("ends it when the turn is released after its first use gave up waiting", async () => {
    const { releaseRunBearer } = await import("../../run-tokens.js");
    const { authorization } = await request(true);
    await expect(authorization!()).rejects.toThrow("timed out");
    const released = releaseRunBearer(authorization);
    arrive();
    await released;
    expect(end).toHaveBeenCalledOnce();
  });
});
