import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  exchangeAgentToken,
  exchangeBotLink,
  resetSubjectExchangeCacheForTests,
  subjectExchangeCacheForTests,
} from "../token-exchange-subjects.js";

const AGENT_TOKEN = "eyJhbGciOiJSUzI1NiJ9.agent-token-payload.signature";
const BOT_CREDENTIAL = "slk_test_bot_credential_0123456789";
const BOT_USER = { tenant: "T1", user: "U1" };
const LINKED = { externalId: "user_workos_1", organizationId: "org_1" };
const NOW = 1_800_000_000_000;

function exchanged(overrides: Record<string, unknown> = {}) {
  return Response.json({
    ok: true,
    token: "exchanged-jwt",
    expiresAt: NOW + 600_000,
    userId: "user_doc_1",
    externalId: "user_workos_1",
    organizationId: "org_1",
    ...overrides,
  });
}

function sentBody(fetchMock: ReturnType<typeof vi.fn>, call = 0) {
  const [url, init] = fetchMock.mock.calls[call] as unknown as [
    string,
    RequestInit & { headers: Record<string, string> },
  ];
  return { url, headers: init.headers, body: JSON.parse(String(init.body)) };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("CONVEX_HTTP_URL", "https://backend.example.convex.site");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "service-token-for-tests");
  resetSubjectExchangeCacheForTests();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("exchangeAgentToken", () => {
  it("forwards the agent token with the service credential and returns the backend's token", async () => {
    const fetchMock = vi.fn(async () => exchanged());
    vi.stubGlobal("fetch", fetchMock);

    await expect(exchangeAgentToken(AGENT_TOKEN, "rest")).resolves.toEqual({
      kind: "exchanged",
      value: {
        token: "exchanged-jwt",
        expiresAt: NOW + 600_000,
        userId: "user_doc_1",
        externalId: "user_workos_1",
        organizationId: "org_1",
      },
    });
    const sent = sentBody(fetchMock);
    expect(sent.url).toBe(
      "https://backend.example.convex.site/web/token-exchange",
    );
    expect(sent.headers["x-inspector-service-token"]).toBe(
      "service-token-for-tests",
    );
    expect(sent.body).toEqual({
      subject_token_type: "agent",
      subject_token: AGENT_TOKEN,
      surface: "rest",
    });
  });

  it("reuses the token until a minute before it expires, and never keeps the agent token", async () => {
    const fetchMock = vi.fn(async () =>
      exchanged({ expiresAt: NOW + 300_000 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await exchangeAgentToken(AGENT_TOKEN, "rest");
    vi.setSystemTime(NOW + 239_000);
    await exchangeAgentToken(AGENT_TOKEN, "rest");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + 240_000);
    await exchangeAgentToken(AGENT_TOKEN, "rest");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const { keys, values } = subjectExchangeCacheForTests();
    expect(keys).toEqual([expect.stringMatching(/^agent:rest:[0-9a-f]{64}$/)]);
    expect(JSON.stringify({ keys, values })).not.toContain(AGENT_TOKEN);
  });

  it("asks once for concurrent requests with the same token", async () => {
    const fetchMock = vi.fn(async () => exchanged());
    vi.stubGlobal("fetch", fetchMock);
    await Promise.all([
      exchangeAgentToken(AGENT_TOKEN, "rest"),
      exchangeAgentToken(AGENT_TOKEN, "rest"),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns refusals with their reason, and never caches them", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json(
        { ok: false, reason: "not_member", error: "Not a member." },
        { status: 403 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const refusal = {
      kind: "refused",
      status: 403,
      reason: "not_member",
      message: "Not a member.",
    };
    await expect(exchangeAgentToken(AGENT_TOKEN, "rest")).resolves.toEqual(
      refusal,
    );
    await expect(exchangeAgentToken(AGENT_TOKEN, "rest")).resolves.toEqual(
      refusal,
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(subjectExchangeCacheForTests().keys).toEqual([]);
  });

  it("is unsupported by a backend without the route, or without the agent type", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Not found", { status: 404 })),
    );
    await expect(exchangeAgentToken(AGENT_TOKEN, "rest")).resolves.toEqual({
      kind: "unsupported",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { ok: false, code: "unsupported_subject_token_type" },
          { status: 400 },
        ),
      ),
    );
    await expect(exchangeAgentToken(AGENT_TOKEN, "rest")).resolves.toEqual({
      kind: "unsupported",
    });
  });

  it("throws on any other failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ ok: false, code: "VALIDATION_ERROR" }, { status: 400 }),
      ),
    );
    await expect(exchangeAgentToken(AGENT_TOKEN, "rest")).rejects.toThrow(
      "Token exchange failed (400)",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ok: true, token: "x" })),
    );
    await expect(exchangeAgentToken(AGENT_TOKEN, "rest")).rejects.toThrow(
      "Token exchange failed (200)",
    );
  });
});

describe("exchangeBotLink", () => {
  it("forwards the bot's credential and the chat user it names", async () => {
    const fetchMock = vi.fn(async () => exchanged());
    vi.stubGlobal("fetch", fetchMock);
    const result = await exchangeBotLink(BOT_CREDENTIAL, BOT_USER, LINKED);
    expect(result).toMatchObject({
      kind: "exchanged",
      value: { token: "exchanged-jwt", externalId: "user_workos_1" },
    });
    expect(sentBody(fetchMock).body).toEqual({
      subject_token_type: "bot_link",
      subject_token: BOT_CREDENTIAL,
      bot_user: BOT_USER,
    });
  });

  it("caches per chat user and per linked account, never keeping the credential", async () => {
    const fetchMock = vi.fn(async () => exchanged());
    vi.stubGlobal("fetch", fetchMock);

    await exchangeBotLink(BOT_CREDENTIAL, BOT_USER, LINKED);
    await exchangeBotLink(BOT_CREDENTIAL, BOT_USER, LINKED);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockImplementationOnce(async () =>
      exchanged({ externalId: "user_workos_2" }),
    );
    await exchangeBotLink(
      BOT_CREDENTIAL,
      { tenant: "T1", user: "U2" },
      { externalId: "user_workos_2", organizationId: "org_1" },
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Relinked to another organization: the old token is not reused.
    fetchMock.mockImplementationOnce(async () =>
      exchanged({ organizationId: "org_2" }),
    );
    await exchangeBotLink(BOT_CREDENTIAL, BOT_USER, {
      externalId: "user_workos_1",
      organizationId: "org_2",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const { keys, values } = subjectExchangeCacheForTests();
    expect(keys).toHaveLength(3);
    expect(JSON.stringify({ keys, values })).not.toContain(BOT_CREDENTIAL);
  });

  it("refuses to use, or cache, a token for another account than the link names", async () => {
    const fetchMock = vi.fn(async () =>
      exchanged({ organizationId: "org_other" }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      exchangeBotLink(BOT_CREDENTIAL, BOT_USER, LINKED),
    ).rejects.toThrow("another account");
    expect(subjectExchangeCacheForTests().keys).toEqual([]);
  });

  it("is unsupported by a backend without the bot_link type", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { ok: false, code: "unsupported_subject_token_type" },
          { status: 400 },
        ),
      ),
    );
    await expect(
      exchangeBotLink(BOT_CREDENTIAL, BOT_USER, LINKED),
    ).resolves.toEqual({ kind: "unsupported" });
  });
});
