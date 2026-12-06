import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../../config.js", () => ({ HOSTED_MODE: true }));
vi.mock("../logger.js", () => ({ logger: { info: vi.fn() } }));
import { hostedMcpBackpressureFetch } from "../mcp-backpressure.js";
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
describe("hosted MCP admission adapter", () => {
  it("sends only service credentials and authorized scope to Convex", async () => {
    vi.stubEnv("MCPJAM_MCP_BACKPRESSURE_SERVER_IDS", "server-1");
    vi.stubEnv("CONVEX_HTTP_URL", "https://fixture.convex.site");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture-service-token");
    const control = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ allowed: true, retryAfterMs: 0, reason: "ready" }),
      )
      .mockResolvedValueOnce(Response.json({ recorded: true }));
    vi.stubGlobal("fetch", control);
    const upstream = vi.fn(
      async () =>
        new Response("busy", { status: 429, headers: { "Retry-After": "2" } }),
    );
    const wrapped = hostedMcpBackpressureFetch({
      fetch: upstream,
      projectId: "project-1",
      serverId: "server-1",
      userId: "user-1",
      connectionId: "connection-1",
    });
    const init = {
      method: "POST",
      headers: { Authorization: "Bearer upstream-fixture" },
      body: JSON.stringify({ method: "tools/call" }),
    };
    expect((await wrapped("https://upstream.example/mcp", init)).status).toBe(
      429,
    );
    expect(upstream).toHaveBeenCalledExactlyOnceWith(
      "https://upstream.example/mcp",
      init,
    );
    expect(control).toHaveBeenCalledTimes(2);
    const [url, request] = control.mock.calls[0];
    expect(url).toBe(
      "https://fixture.convex.site/internal/mcp-backpressure/admit",
    );
    expect(request.headers).toEqual({
      "Content-Type": "application/json",
      "x-inspector-service-token": "fixture-service-token",
    });
    expect(JSON.parse(request.body)).toEqual({
      projectId: "project-1",
      serverId: "server-1",
      userId: "user-1",
      connectionId: "connection-1",
    });
    expect(JSON.parse(control.mock.calls[1][1].body)).toMatchObject({
      status: 429,
      retryAfterMs: 2000,
    });
  });
  it("does not install a coordinator for unenrolled connections", () => {
    vi.stubEnv("MCPJAM_MCP_BACKPRESSURE_SERVER_IDS", "other");
    const upstream = vi.fn();
    expect(
      hostedMcpBackpressureFetch({
        fetch: upstream,
        projectId: "p",
        serverId: "s",
      }),
    ).toBe(upstream);
  });
  it("sends launch scope for an unenrolled server and reports a 402 without a cooldown hint", async () => {
    vi.useFakeTimers();
    vi.stubEnv("MCPJAM_MCP_BACKPRESSURE_SERVER_IDS", "");
    vi.stubEnv("CONVEX_HTTP_URL", "https://fixture.convex.site");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture-service-token");
    const control = vi.fn()
      .mockResolvedValueOnce(Response.json({ allowed: true, retryAfterMs: 0, reason: "ready" }))
      .mockResolvedValueOnce(Response.json({ recorded: true }));
    vi.stubGlobal("fetch", control);
    const upstream = vi.fn(async () => new Response("quota", {
      status: 402, headers: { "Retry-After": "60" },
    }));
    const wrapped = hostedMcpBackpressureFetch({
      fetch: upstream, projectId: "p", serverId: "s", userId: "u",
      swarmRunId: "sr_fixture", swarmGeneration: 3, connectionId: "account",
    });
    const response = await wrapped("https://upstream.example/mcp", { method: "POST" });
    expect(response.status).toBe(402);
    expect(upstream).toHaveBeenCalledTimes(1);
    const scope = {
      projectId: "p", serverId: "s", userId: "u",
      swarmRunId: "sr_fixture", swarmGeneration: 3, connectionId: "account", includePilot: false,
    };
    expect(control.mock.calls.map(([, request]) => JSON.parse(request.body))).toEqual([
      { ...scope, maxWaitMs: 65_000 },
      { ...scope, status: 402 },
    ]);
  });
  it("waits for a reserved slot and rechecks it with the remaining request budget", async () => {
    vi.useFakeTimers();
    vi.stubEnv("MCPJAM_MCP_BACKPRESSURE_SERVER_IDS", "");
    vi.stubEnv("CONVEX_HTTP_URL", "https://fixture.convex.site");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture-service-token");
    const control = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          allowed: false,
          retryAfterMs: 1_000,
          reason: "reserved",
          reserved: true,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ allowed: true, retryAfterMs: 0, reason: "ready" }),
      );
    vi.stubGlobal("fetch", control);
    const upstream = vi.fn(async () => new Response("ready"));
    const wrapped = hostedMcpBackpressureFetch({
      fetch: upstream,
      projectId: "p",
      serverId: "s",
      userId: "u",
      swarmRunId: "sr_fixture",
      requestTimeoutMs: 10_000,
    });
    const response = wrapped("https://upstream.example/mcp", {
      method: "POST",
      body: JSON.stringify({ method: "tools/call", id: 7 }),
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(control).toHaveBeenCalledTimes(1);
    expect(upstream).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect((await response).status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
    const scope = {
      projectId: "p",
      serverId: "s",
      userId: "u",
      swarmRunId: "sr_fixture",
      includePilot: false,
    };
    expect(
      control.mock.calls.map(([, request]) => JSON.parse(request.body)),
    ).toEqual([
      { ...scope, maxWaitMs: 5_000 },
      { ...scope, maxWaitMs: 4_000, reserved: true },
    ]);
  });

  it("passes through a 429 when the coordinator has no cooldown to record", async () => {
    vi.stubEnv("MCPJAM_MCP_BACKPRESSURE_SERVER_IDS", "");
    vi.stubEnv("CONVEX_HTTP_URL", "https://fixture.convex.site");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture-service-token");
    const control = vi.fn()
      .mockResolvedValueOnce(
        Response.json({ allowed: true, retryAfterMs: 0, reason: "ready" }),
      )
      .mockResolvedValueOnce(Response.json({ recorded: false }))
      .mockResolvedValueOnce(
        Response.json({ allowed: true, retryAfterMs: 0, reason: "ready" }),
      );
    vi.stubGlobal("fetch", control);
    const upstream = vi.fn()
      .mockResolvedValueOnce(new Response("busy", { status: 429 }))
      .mockResolvedValueOnce(new Response("ready"));
    const wrapped = hostedMcpBackpressureFetch({
      fetch: upstream,
      projectId: "p",
      serverId: "s",
      userId: "u",
      swarmRunId: "sr_fixture",
    });
    const url = "https://upstream.example/mcp";
    const init = { method: "POST" };

    expect((await wrapped(url, init)).status).toBe(429);
    expect((await wrapped(url, init)).status).toBe(200);
  });

  it("fails closed when enrolled identity is absent", () => {
    vi.stubEnv("MCPJAM_MCP_BACKPRESSURE_SERVER_IDS", "s");
    expect(() =>
      hostedMcpBackpressureFetch({
        fetch: vi.fn(),
        projectId: "p",
        serverId: "s",
      }),
    ).toThrow("mcp_admission_unavailable");
  });

  it("refuses waits past the Swarm server's configured request timeout", async () => {
    vi.stubEnv("CONVEX_HTTP_URL", "https://fixture.convex.site");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture-service-token");
    vi.stubGlobal("fetch", vi.fn(async () =>
      Response.json({ allowed: false, retryAfterMs: 25_000, reason: "cooldown" }),
    ));
    const upstream = vi.fn<typeof fetch>();
    const wrapped = hostedMcpBackpressureFetch({
      fetch: upstream,
      projectId: "p",
      serverId: "s",
      userId: "u",
      swarmRunId: "sr_fixture",
      requestTimeoutMs: 10_000,
    });
    await expect(wrapped("https://upstream.example/mcp", {
      method: "POST",
      body: JSON.stringify({ method: "tools/call", id: 7 }),
    })).rejects.toMatchObject({ code: "mcp_admission_wait_exhausted" });
    expect(upstream).not.toHaveBeenCalled();
  });
});
