import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono, type Context } from "hono";
import type { MrtrOperationState } from "@mcpjam/sdk";
import { setRequestLocal } from "../../middleware/request-local.js";
import { exchangedBearerResolver } from "../exchanged-bearer.js";
import {
  MrtrSuspendedSignal,
  createHostedMrtrCollector,
  resumeMrtrContinuationLeg,
} from "../mrtr-hosted-collector.js";
import {
  encodeResumeState,
  type ClaimedContinuationState,
} from "../mrtr-continuation-state.js";

/**
 * An `sk_` key's exchanged token lasts at most 10 minutes and can't be
 * renewed, so work kept past the request that captured it (a manager's 401
 * refresh, a turn's MRTR store writes) must resolve the bearer again when it
 * uses it. Each test captures at T0 and uses the bearer 45 s later, when a
 * token with 60 s left at capture is no longer sent.
 */
const T0 = Date.UTC(2026, 10, 30, 12);
const LATER = T0 + 45_000;

const mint = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  mint.mockReset();
  mint.mockImplementation(async () =>
    Response.json({
      ok: true,
      token: "delegated-jwt",
      expiresAt: Date.now() + 2 * 60 * 60 * 1000,
    }),
  );
  vi.stubGlobal("fetch", mint);
  vi.stubEnv("CONVEX_HTTP_URL", "https://convex.test");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "svc");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** What `exchangedBearerResolver` gave a real request, once it has ended. */
async function captured(seed: (c: Context) => void) {
  let resolver: ReturnType<typeof exchangedBearerResolver>;
  const app = new Hono().get("/", (c) => {
    seed(c);
    resolver = exchangedBearerResolver(c);
    return c.text("ok");
  });
  await app.request("/", { headers: { Authorization: "Bearer caller-jwt" } });
  return resolver;
}

/** A distinct user per test, so the mint cache can't answer for another. */
function exchangedCaller(workosUserId: string) {
  return (c: Context) => {
    c.set("authMethod", "workos_api_key");
    c.set("workosUserId", workosUserId);
    c.set("mcpjamOrganizationId", "org_1");
    setRequestLocal(c, "exchangedConvexBearer", {
      token: "exchanged-jwt",
      expiresAt: Date.now() + 60_000,
    });
  };
}

function mintHeaders() {
  const init = mint.mock.calls[0]?.[1] as RequestInit | undefined;
  return init?.headers as Record<string, string> | undefined;
}

describe("exchangedBearerResolver", () => {
  it("is undefined unless the request's Convex bearer is an exchanged token", async () => {
    expect(
      await captured((c) => c.set("authMethod", "authkit_jwt")),
    ).toBeUndefined();
    expect(
      await captured((c) => {
        c.set("authMethod", "workos_api_key");
        c.set("workosUserId", "workos|acting-as");
        c.set("mcpjamOrganizationId", "org_1");
      }),
    ).toBeUndefined();
    // A turn's own authorization is the bearer then, not the exchanged token.
    expect(
      await captured((c) => {
        exchangedCaller("workos|turn")(c);
        setRequestLocal(c, "turnAuthorizationBearer", async () => "turn-jwt");
      }),
    ).toBeUndefined();
  });

  it("resolves the exchanged token while it has life left, then a token minted for the same user and organization", async () => {
    const resolve = await captured(exchangedCaller("workos|later"));
    expect(await resolve!()).toBe("exchanged-jwt");
    expect(mint).not.toHaveBeenCalled();

    vi.setSystemTime(LATER);
    expect(await resolve!()).toBe("delegated-jwt");
    expect(String(mint.mock.calls[0]?.[0])).toBe(
      "https://convex.test/web/delegated-token",
    );
    expect(mintHeaders()).toMatchObject({
      "x-mcpjam-acting-as": "workos|later",
      "x-mcpjam-acting-in-org": "org_1",
    });
  });
});

function suspendedState(): MrtrOperationState {
  return {
    opId: "op-1",
    method: "tools/call",
    originalParams: { name: "do_thing", arguments: {} },
    round: 0,
    maxRounds: 10,
    requestState: "opaque",
    pendingInputRequests: {
      q1: {
        method: "elicitation/create",
        params: {
          mode: "form",
          message: "Your name?",
          requestedSchema: { type: "object" },
        },
      },
    },
  } as unknown as MrtrOperationState;
}

/** A continuation store that records which bearer each call was sent. */
function recordingStore(sideEffecting: boolean) {
  const sent: Array<[string, string]> = [];
  const record =
    <R>(call: string, answer: R) =>
    async (token: string) => {
      sent.push([call, token]);
      return answer;
    };
  const claimed: ClaimedContinuationState = {
    continuationId: "cont-1",
    serverId: "srv-1",
    operationId: "op-1",
    operationMethod: "tools/call",
    sideEffecting,
    negotiatedEra: "modern",
    projectId: "proj-1",
    resumeState: encodeResumeState(suspendedState()),
    round: 0,
    maxRounds: 10,
    attempt: 0,
  };
  const deps = {
    submission: {
      continuationId: "cont-1",
      round: 0,
      responses: {
        q1: { action: "accept" as const, content: { name: "Ada" } },
      },
    },
    bindingFingerprint: "fp",
    claim: record("claim", {
      ok: true,
      state: claimed,
      status: "resuming",
      stateVersion: 1,
    }) as never,
    submitResponse: record("submit", {
      ok: true,
      idempotent: false,
      stateVersion: 2,
    }) as never,
    markWireStarted: record("markWireStarted", {
      ok: true,
      attempt: 1,
    }) as never,
    finalize: record("finalize", {
      ok: true,
      stateVersion: 3,
      status: "completed",
    }) as never,
    resuspend: record("resuspend", {
      ok: true,
      status: "awaiting_input",
      round: 1,
      stateVersion: 3,
      expiresAt: LATER + 60_000,
    }) as never,
    cancel: record("cancel", { ok: true, status: "indeterminate" }) as never,
    release: record("release", { ok: true, status: "awaiting_input" }) as never,
  };
  return { sent, deps };
}

describe("the MRTR store, with an exchanged token captured when the turn began", () => {
  it("persists a round with the bearer resolved when the round suspends", async () => {
    const bearer = await captured(exchangedCaller("workos|suspend"));
    const create = vi.fn(async (_bearer: string) => ({
      ok: true as const,
      continuationId: "cont-1",
      status: "awaiting_input" as const,
      round: 0,
      stateVersion: 1,
      expiresAt: LATER + 60_000,
      createdAt: LATER,
      idempotent: false,
    }));
    const collector = createHostedMrtrCollector({
      bearer: bearer!,
      projectId: "proj-1",
      serverId: "srv-1",
      negotiatedEra: "modern",
      bindingFingerprint: "fp",
      emit: () => {},
      create: create as never,
      mintId: () => "cont-1",
    });

    vi.setSystemTime(LATER);
    const state = suspendedState();
    await expect(
      collector({ state, inputRequests: state.pendingInputRequests }),
    ).rejects.toBeInstanceOf(MrtrSuspendedSignal);
    expect(create.mock.calls[0]?.[0]).toBe("delegated-jwt");
  });

  it("reads the bearer at each store call of a resume leg", async () => {
    const bearer = await captured(exchangedCaller("workos|resume"));
    const { sent, deps } = recordingStore(false);

    const outcome = await resumeMrtrContinuationLeg({
      ...deps,
      bearer: bearer!,
      driveLeg: async () => {
        // The MCP call outlasts the exchanged token.
        vi.setSystemTime(LATER);
        return { status: "complete", result: {} };
      },
    });

    expect(outcome.outcome).toBe("completed");
    expect(sent).toEqual([
      ["claim", "exchanged-jwt"],
      ["submit", "exchanged-jwt"],
      ["finalize", "delegated-jwt"],
    ]);
  });
});

/**
 * Once the MCP leg has gone out, a bearer that can't be resolved (the
 * exchanged token ran out and no new one could be minted) must end the leg
 * the way a failed store write does: a side-effecting operation reports
 * `indeterminate`, with its result when it has one, rather than throwing.
 */
describe("a resume leg whose bearer can't be resolved after the wire left", () => {
  function bearerThatStops() {
    let usable = true;
    return {
      bearer: async () => {
        if (!usable) throw new Error("Delegated token exchange failed (502)");
        return "b";
      },
      stop: () => {
        usable = false;
      },
    };
  }

  it("keeps a completed side-effecting result and reports indeterminate when finalize has no bearer", async () => {
    const { bearer, stop } = bearerThatStops();
    const { sent, deps } = recordingStore(true);
    const emitted: Array<{ kind: string; indeterminate?: boolean }> = [];
    const outcome = await resumeMrtrContinuationLeg({
      ...deps,
      bearer,
      emit: (event) => emitted.push(event),
      driveLeg: async () => {
        stop();
        return { status: "complete", result: { content: "done" } };
      },
    });
    expect(outcome).toMatchObject({
      outcome: "indeterminate",
      result: { content: "done" },
    });
    expect(emitted).toContainEqual(
      expect.objectContaining({ kind: "resolved", indeterminate: true }),
    );
    expect(sent.map(([call]) => call)).toEqual([
      "claim",
      "submit",
      "markWireStarted",
    ]);
  });

  it("reports indeterminate when re-suspending has no bearer", async () => {
    const { bearer, stop } = bearerThatStops();
    const { sent, deps } = recordingStore(true);
    const outcome = await resumeMrtrContinuationLeg({
      ...deps,
      bearer,
      driveLeg: async () => {
        stop();
        return {
          status: "input_required",
          state: { ...suspendedState(), round: 1 },
        };
      },
    });
    expect(outcome.outcome).toBe("indeterminate");
    expect(sent.map(([call]) => call)).not.toContain("resuspend");
  });

  it("stays indeterminate when the cancel after a failed leg has no bearer", async () => {
    const { bearer, stop } = bearerThatStops();
    const { deps } = recordingStore(true);
    const outcome = await resumeMrtrContinuationLeg({
      ...deps,
      bearer,
      driveLeg: async () => {
        stop();
        throw new Error("worker crashed mid-wire");
      },
    });
    expect(outcome).toMatchObject({
      outcome: "indeterminate",
      reason: "worker crashed mid-wire",
    });
  });

  it("fails a replayable leg as for a store error when finalize has no bearer", async () => {
    const { bearer, stop } = bearerThatStops();
    const { deps } = recordingStore(false);
    const outcome = await resumeMrtrContinuationLeg({
      ...deps,
      bearer,
      driveLeg: async () => {
        stop();
        return { status: "complete", result: {} };
      },
    });
    expect(outcome).toMatchObject({ outcome: "failed", status: 502 });
  });
});
