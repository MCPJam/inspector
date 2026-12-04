import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bindGrant,
  exchangeForApprovedAction,
  grantBehind,
  bindRelease,
  callerContextForRun,
  releaseRunBearer,
  requestBackgroundGrant,
  startGrantBearer,
} from "../run-tokens.js";

const NOW = 1_800_000_000_000;
const BACKEND = "https://backend.example.convex.site";
const MINUTE = 60_000;

type Call = { url: string; headers: Record<string, string>; body: unknown };

function calls(fetchMock: ReturnType<typeof vi.fn>): Call[] {
  return fetchMock.mock.calls.map((call) => {
    const [url, init] = call as unknown as [string, RequestInit];
    return {
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)),
    };
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("CONVEX_HTTP_URL", BACKEND);
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "service-token-for-tests");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("requestBackgroundGrant", () => {
  const run = {
    kind: "swarm_run" as const,
    runId: "launch-1",
    projectId: "p1",
  };

  it("sends a browser session as the request's bearer, with the run and its budget", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        ok: true,
        token: "grant-jwt",
        expiresAt: NOW + 30 * MINUTE,
        grantId: "grant_1",
        budgetEndsAt: NOW + 12 * 60 * MINUTE,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      requestBackgroundGrant({ type: "session", bearer: "session-jwt" }, run),
    ).resolves.toEqual({
      kind: "granted",
      grant: {
        token: "grant-jwt",
        expiresAt: NOW + 30 * MINUTE,
        grantId: "grant_1",
      },
    });
    const [call] = calls(fetchMock);
    expect(call.url).toBe(`${BACKEND}/web/token-exchange`);
    expect(call.headers).toMatchObject({
      Authorization: "Bearer session-jwt",
      "x-inspector-service-token": "service-token-for-tests",
    });
    expect(call.body).toEqual({
      subject_token_type: "session",
      background: {
        runKind: "swarm_run",
        runId: "launch-1",
        projectId: "p1",
        budgetSeconds: 12.5 * 3600,
      },
    });
  });

  it("sends an sk_ key as the subject token, never as the bearer", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        ok: true,
        token: "t",
        expiresAt: NOW + MINUTE,
        grantId: "g",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await requestBackgroundGrant(
      { type: "api_key", key: "sk_live_key", surface: "rest" },
      { ...run, kind: "chat_turn" },
    );
    const [call] = calls(fetchMock);
    expect(call.headers).not.toHaveProperty("Authorization");
    expect(call.body).toMatchObject({
      subject_token_type: "api_key",
      subject_token: "sk_live_key",
      surface: "rest",
      background: { runKind: "chat_turn", budgetSeconds: 2 * 3600 },
    });
  });

  it("passes a refusal on with the backend's reason and message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { ok: false, reason: "project_unavailable", error: "No access." },
          { status: 403 },
        ),
      ),
    );
    await expect(
      requestBackgroundGrant({ type: "session", bearer: "s" }, run),
    ).resolves.toEqual({
      kind: "refused",
      status: 403,
      reason: "project_unavailable",
      message: "No access.",
    });
  });

  it.each([
    ["no exchange route", new Response("Not found", { status: 404 })],
    ["no session subject", Response.json({ ok: false }, { status: 400 })],
    [
      "an exchange that ignores background",
      Response.json({ ok: true, token: "plain", expiresAt: NOW + MINUTE }),
    ],
  ])(
    "reports a backend without grants (%s) as unsupported",
    async (_, answer) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => answer),
      );
      await expect(
        requestBackgroundGrant({ type: "session", bearer: "s" }, run),
      ).resolves.toMatchObject({ kind: "unsupported" });
    },
  );

  it("throws when the backend fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 502 })),
    );
    await expect(
      requestBackgroundGrant({ type: "session", bearer: "s" }, run),
    ).rejects.toThrow("Background grant failed (502)");
  });

  it.each([
    ["no expiry", { token: "t", grantId: "g" }],
    [
      "an expiry that is not a number",
      { token: "t", expiresAt: "soon", grantId: "g" },
    ],
    ["no token", { expiresAt: NOW + MINUTE, grantId: "g" }],
  ])(
    "throws for a grant it cannot use (%s), never treating it as no grants",
    async (_, body) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ ok: true, ...body })),
      );
      await expect(
        requestBackgroundGrant({ type: "session", bearer: "s" }, run),
      ).rejects.toThrow("Background grant failed (200)");
    },
  );
});

describe("startGrantBearer", () => {
  const grant = {
    token: "grant-1",
    expiresAt: NOW + 30 * MINUTE,
    grantId: "g1",
  };

  it("renews at half its life with its own token, and tells listeners", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        ok: true,
        token: "grant-2",
        expiresAt: NOW + 45 * MINUTE,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const bearer = startGrantBearer(grant);
    const seen: string[] = [];
    bearer.onRenew((token) => seen.push(token));

    await vi.advanceTimersByTimeAsync(15 * MINUTE - 1);
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const [call] = calls(fetchMock);
    expect(call.url).toBe(`${BACKEND}/web/token-renew`);
    expect(call.headers).toMatchObject({
      Authorization: "Bearer grant-1",
      "x-inspector-service-token": "service-token-for-tests",
    });
    expect(bearer.current()).toBe("grant-2");
    expect(seen).toEqual(["grant-2"]);
    await bearer.release();
  });

  it("stops the run at its next use once renewal is refused, keeping the last token for its final writes", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ ok: false, reason: "session_revoked" }, { status: 403 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const bearer = startGrantBearer(grant);
    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    expect(() => bearer.current()).toThrow(
      "token_renewal_failed: session_revoked",
    );
    expect(bearer.last()).toBe("grant-1");
    expect(bearer.refusal()).toBe("session_revoked");
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("retries a renewal that failed for a transient reason", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("socket hang up"))
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          token: "grant-2",
          expiresAt: NOW + 50 * MINUTE,
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const bearer = startGrantBearer(grant);
    await vi.advanceTimersByTimeAsync(15 * MINUTE + 30_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(bearer.current()).toBe("grant-2");
    await bearer.release();
  });

  it("ends the grant once, with its current token, and renews no more", async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const bearer = startGrantBearer(grant);
    await Promise.all([bearer.release(), bearer.release()]);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    const sent = calls(fetchMock);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      url: `${BACKEND}/web/token-revoke-grant`,
      headers: { Authorization: "Bearer grant-1" },
      body: { grantId: "g1" },
    });
  });

  it("does not fail the run when the grant can't be ended", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    await expect(startGrantBearer(grant).release()).resolves.toBeUndefined();
  });
});

describe("what a run holds", () => {
  it("ends the grant behind a bound holder, and ignores anything else", async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const bearer = startGrantBearer({
      token: "grant-1",
      expiresAt: NOW + 30 * MINUTE,
      grantId: "g1",
    });
    const thunk = bindGrant(async () => bearer.current(), bearer);
    expect(grantBehind(thunk)).toBe(bearer);
    await releaseRunBearer(async () => "legacy");
    await releaseRunBearer(undefined);
    expect(fetchMock).not.toHaveBeenCalled();
    await releaseRunBearer(thunk);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("ends a grant made after the holder was handed out", async () => {
    const release = vi.fn(async () => {});
    const holder = bindRelease(async () => "token", release);
    expect(grantBehind(holder)).toBeUndefined();
    await releaseRunBearer(holder);
    expect(release).toHaveBeenCalledOnce();
  });

  it("drops acting-as from an org-bound caller only when its run holds a grant", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ok: true })),
    );
    const setLogContext = vi.fn();
    const caller = {
      authMethod: "workos_api_key",
      workosUserId: "user_1",
      mcpjamOrganizationId: "org_1",
      exchangedBearer: "exchanged",
      exchangedBearerExpiresAt: NOW + MINUTE,
      setLogContext,
    };
    const legacy = async () => "minted";
    expect(callerContextForRun(caller, legacy)).toBe(caller);
    expect(callerContextForRun(caller, undefined)).toBe(caller);
    const bearer = startGrantBearer({
      token: "grant-1",
      expiresAt: NOW + 30 * MINUTE,
      grantId: "g1",
    });
    const thunk = bindGrant(async () => bearer.current(), bearer);
    expect(callerContextForRun(caller, thunk)).toEqual({
      authMethod: undefined,
      workosUserId: undefined,
      mcpjamOrganizationId: undefined,
      exchangedBearer: undefined,
      exchangedBearerExpiresAt: undefined,
      setLogContext,
    });
    expect(callerContextForRun(caller, bearer)).toEqual(
      callerContextForRun(caller, thunk),
    );
  });
});

describe("exchangeForApprovedAction", () => {
  it("exchanges the key uncached, naming the action and the request", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ ok: true, token: "action-jwt", expiresAt: NOW + MINUTE }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const attribution = { agentActionId: "action_1", requestId: "req_1" };
    await expect(
      exchangeForApprovedAction("sk_live_key", "rest", attribution),
    ).resolves.toEqual({ kind: "exchanged", token: "action-jwt" });
    await exchangeForApprovedAction("sk_live_key", "rest", attribution);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(calls(fetchMock)[0].body).toEqual({
      subject_token_type: "api_key",
      subject_token: "sk_live_key",
      surface: "rest",
      attribution,
    });
  });

  it("reports a refusal, and a backend without the exchange as unsupported", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({ reason: "not_member" }, { status: 403 }),
        )
        .mockResolvedValueOnce(new Response("", { status: 404 })),
    );
    await expect(
      exchangeForApprovedAction("sk_k", "rest", { agentActionId: "a" }),
    ).resolves.toMatchObject({
      kind: "refused",
      status: 403,
      reason: "not_member",
    });
    await expect(
      exchangeForApprovedAction("sk_k", "rest", { agentActionId: "a" }),
    ).resolves.toEqual({ kind: "unsupported" });
  });
});
