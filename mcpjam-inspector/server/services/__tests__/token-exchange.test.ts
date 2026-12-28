import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  evictExchangedApiKey,
  exchangeApiKey,
  resetTokenExchangeCacheForTests,
  tokenExchangeCacheForTests,
} from "../token-exchange.js";

import { lookupWorkosKeyBinding } from "../workos-key-bindings.js";

vi.mock("../workos-key-bindings.js", () => ({ lookupWorkosKeyBinding: vi.fn() }));
const lookupBinding = vi.mocked(lookupWorkosKeyBinding);
const KEY = "sk_test_raw_key_value_0123456789";
const NOW = 1_800_000_000_000;

function exchanged(expiresAt = NOW + 600_000) {
  return Response.json({
    ok: true,
    token: "exchanged-jwt",
    expiresAt,
    apiKeyId: "api_key_1",
    userId: "user_doc_1",
    externalId: "user_workos_1",
    organizationId: "org_1",
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("CONVEX_HTTP_URL", "https://backend.example.convex.site");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "service-token-for-tests");
  lookupBinding.mockReset().mockResolvedValue({ mcpjamOrganizationId: "org_1" });
  resetTokenExchangeCacheForTests();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("exchangeApiKey", () => {
  it("caches the backend policy and evicts only the token that was refused", async () => {
    const policy = {
      plan: "team",
      apiRead: { capacity: 120, ratePerMinute: 600 },
      mcpOperation: { capacity: 8, ratePerMinute: 30 },
    };
    const fetchMock = vi.fn(async () =>
      Response.json({ ...(await exchanged().json()), policy }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(exchangeApiKey(KEY, "rest")).resolves.toMatchObject({
      value: { policy },
    });
    evictExchangedApiKey(KEY, "rest", "previous-token");
    await exchangeApiKey(KEY, "rest");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    evictExchangedApiKey(KEY, "rest", "exchanged-jwt");
    await exchangeApiKey(KEY, "rest");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("presents the key with the service credential and returns the backend's token", async () => {
    const fetchMock = vi.fn(async () => exchanged());
    vi.stubGlobal("fetch", fetchMock);

    await expect(exchangeApiKey(KEY, "rest")).resolves.toEqual({
      kind: "exchanged",
      value: {
        token: "exchanged-jwt",
        expiresAt: NOW + 600_000,
        apiKeyId: "api_key_1",
        userId: "user_doc_1",
        externalId: "user_workos_1",
        organizationId: "org_1",
      },
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit & { headers: Record<string, string> },
    ];
    expect(url).toBe("https://backend.example.convex.site/web/token-exchange");
    expect(init.headers["x-inspector-service-token"]).toBe(
      "service-token-for-tests",
    );
    expect(init.headers).not.toHaveProperty("Authorization");
    expect(JSON.parse(String(init.body))).toEqual({
      subject_token_type: "api_key",
      subject_token: KEY,
      surface: "rest",
    });
  });

  it.each(["inspector", "backend"] as const)("refreshes inside the last minute in %s validation mode", async (validation) => {
    const fetchMock = vi.fn(async () => exchanged());
    vi.stubGlobal("fetch", fetchMock);

    await exchangeApiKey(KEY, "rest", validation);
    vi.setSystemTime(NOW + 539_000);
    await exchangeApiKey(KEY, "rest", validation);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.setSystemTime(NOW + 540_000);
    fetchMock.mockImplementationOnce(async () => exchanged(NOW + 1_140_000));
    const refreshed = await exchangeApiKey(KEY, "rest", validation);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(lookupBinding).toHaveBeenCalledTimes(validation === "inspector" ? 1 : 0);
    expect(refreshed).not.toHaveProperty("validateAtBackend");
  });

  it("re-exchanges instead of serving a binding check completed after eviction", async () => {
    const fetchMock = vi.fn(async () => exchanged());
    vi.stubGlobal("fetch", fetchMock);
    await exchangeApiKey(KEY, "rest");
    const lookup = Promise.withResolvers<{ mcpjamOrganizationId: string }>();
    lookupBinding.mockReturnValueOnce(lookup.promise);

    const inspectorOnly = exchangeApiKey(KEY, "rest");
    const forwarded = await exchangeApiKey(KEY, "rest", "backend");
    expect(forwarded).toMatchObject({ kind: "exchanged", validateAtBackend: true });
    evictExchangedApiKey(KEY, "rest", "exchanged-jwt");
    fetchMock.mockImplementationOnce(async () =>
      Response.json({ reason: "invalid_key" }, { status: 401 }),
    );
    lookup.resolve({ mcpjamOrganizationId: "org_1" });

    expect(await inspectorOnly).toEqual({ kind: "refused", status: 401, reason: "invalid_key" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(tokenExchangeCacheForTests().values).toEqual([]);
  });

  it.each([
    [null, "key_orphaned"],
    [{ mcpjamOrganizationId: "different-org" }, "key_orphaned"],
    [{ mcpjamOrganizationId: "org_1", expiresAt: NOW }, "key_expired"],
  ] as const)("rejects a cached key whose live binding changed", async (binding, reason) => {
    vi.stubGlobal("fetch", vi.fn(async () => exchanged()));
    await exchangeApiKey(KEY, "rest");
    lookupBinding.mockResolvedValue(binding);
    const results = await Promise.all([exchangeApiKey(KEY, "rest"), exchangeApiKey(KEY, "rest")]);
    for (const result of results) expect(result).toEqual({ kind: "refused", status: 401, reason });
    expect(lookupBinding).toHaveBeenCalledExactlyOnceWith("api_key_1");
    expect(tokenExchangeCacheForTests().keys).toEqual([]);
  });

  it("propagates a failed binding lookup before authorizing from cache", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => exchanged()));
    await exchangeApiKey(KEY, "rest");
    lookupBinding.mockRejectedValueOnce(new Error("lookup unavailable"));
    await expect(exchangeApiKey(KEY, "rest")).rejects.toThrow("lookup unavailable");
    await expect(exchangeApiKey(KEY, "rest")).resolves.toMatchObject({ kind: "exchanged" });
  });

  it("keys the cache by a keyed digest and never stores the key itself", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => exchanged()),
    );
    await exchangeApiKey(KEY, "rest");

    const { keys, values } = tokenExchangeCacheForTests();
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^rest:[0-9a-f]{64}$/);
    expect(JSON.stringify({ keys, values })).not.toContain(KEY);
  });

  it("asks once for concurrent requests with the same key", async () => {
    const fetchMock = vi.fn(async () => exchanged());
    vi.stubGlobal("fetch", fetchMock);
    await Promise.all([
      exchangeApiKey(KEY, "rest"),
      exchangeApiKey(KEY, "rest"),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("passes on a refusal with its reason, and caches nothing", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json(
        {
          ok: false,
          code: "UNAUTHORIZED",
          reason: "key_orphaned",
          error: "This API key is not bound to an organization.",
        },
        { status: 401 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(exchangeApiKey(KEY, "rest")).resolves.toEqual({
      kind: "refused",
      status: 401,
      reason: "key_orphaned",
      message: "This API key is not bound to an organization.",
    });
    expect(tokenExchangeCacheForTests().keys).toEqual([]);

    fetchMock.mockImplementationOnce(async () =>
      Response.json({ ok: false, reason: "not_member" }, { status: 403 }),
    );
    await expect(exchangeApiKey(KEY, "rest")).resolves.toMatchObject({
      kind: "refused",
      status: 403,
      reason: "not_member",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("drops a cached token once a refresh is refused", async () => {
    const fetchMock = vi.fn(async () => exchanged());
    vi.stubGlobal("fetch", fetchMock);
    await exchangeApiKey(KEY, "rest");
    vi.setSystemTime(NOW + 550_000);
    fetchMock.mockImplementationOnce(async () =>
      Response.json({ ok: false, reason: "key_invalid" }, { status: 401 }),
    );
    await expect(exchangeApiKey(KEY, "rest")).resolves.toMatchObject({
      kind: "refused",
    });
    expect(tokenExchangeCacheForTests().keys).toEqual([]);
  });

  it("reports a backend without the exchange route as unsupported", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () => new Response("No matching routes found", { status: 404 }),
      ),
    );
    await expect(exchangeApiKey(KEY, "rest")).resolves.toEqual({
      kind: "unsupported",
    });
  });

  it("throws on a backend failure or a malformed answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ok: false }, { status: 500 })),
    );
    await expect(exchangeApiKey(KEY, "rest")).rejects.toThrow(
      "Token exchange failed (500)",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ok: true, token: "x" })),
    );
    await expect(exchangeApiKey(KEY, "rest")).rejects.toThrow(
      "Token exchange failed (200)",
    );
  });

  it("gives up on a body that never finishes, and frees the key for the next request", async () => {
    const fetchMock = vi.fn(
      async (_url: string, init: RequestInit) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"ok":true,'));
              init.signal?.addEventListener("abort", () =>
                controller.error(new DOMException("aborted", "AbortError")),
              );
            },
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const stalled = exchangeApiKey(KEY, "rest");
    const settled = expect(stalled).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(10_000);
    await settled;

    fetchMock.mockImplementationOnce(async () => exchanged());
    await expect(exchangeApiKey(KEY, "rest")).resolves.toMatchObject({
      kind: "exchanged",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("needs the service credential", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "");
    await expect(exchangeApiKey(KEY, "rest")).rejects.toMatchObject({
      name: "ServiceCredentialUnavailableError",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
