import { getFunctionName } from "convex/server";
import { MCPClientManager } from "@mcpjam/sdk";
import { createHmac } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { hostedFixture } from "../journey-provider.js";
import { ConvexHttpClient } from "convex/browser";
import { createSuiteRunRecorder } from "../recorder.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each(["duplicate", "query timeout", "admission timeout"])(
  "stops dispatch and only settles an unowned or matching startup: %s",
  async (scenario) => {
    vi.useFakeTimers();
    vi.stubEnv("CONVEX_HTTP_URL", "https://some.convex.site");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "test-only-inspector-service-token");
    const fixture = hostedFixture({
      serverId: "server",
      authorizationDigest: "a".repeat(64),
    });
    const convexClient = new ConvexHttpClient("https://some.convex.cloud");
    const stalled = new Promise<never>(() => {});
    vi.spyOn(convexClient, "query").mockImplementation(async () => {
      if (scenario === "query timeout") return stalled;
      return scenario === "duplicate"
        ? { runtimeSummary: { attemptId: "A" } }
        : {};
    });
    const mutation = vi
      .spyOn(convexClient, "mutation")
      .mockImplementation(async () => undefined);
    if (scenario === "admission timeout") mutation.mockReturnValueOnce(stalled);
    const recorder = createSuiteRunRecorder({
      convexClient,
      runId: "run",
      suiteId: "suite",
      fixture,
    });
    const result = recorder.beginExecutionAttempt?.({
      caseCount: 1,
      repetitionCount: 1,
      renderConcurrencyLimit: 1,
      modelIdentifiers: [],
    });
    await vi.advanceTimersByTimeAsync(2100);
    await expect(result).resolves.toBe(false);
    if (scenario === "duplicate") {
      expect(mutation).not.toHaveBeenCalled();
      return;
    }
    const [ref, args, options] = mutation.mock.calls.at(-1)!;
    expect(options).toEqual({ skipQueue: true });
    expect(getFunctionName(ref)).toBe("testSuites:updateTestSuiteRun");
    expect(args).toEqual({
      runId: "run",
      status: "failed",
      startupAttemptId:
        scenario === "admission timeout"
          ? mutation.mock.calls[0][1]?.attemptId
          : expect.any(String),
    });
  },
);

it.each(["miss", "quarantine", "transport", "decode", "readback"])(
  "separates a clean miss from provider failures: %s",
  async (scenario) => {
    vi.stubEnv("CONVEX_HTTP_URL", "https://some.convex.site");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "test-only-inspector-service-token");
    const fixture = hostedFixture({
      serverId: "server",
      authorizationDigest: "a".repeat(64),
    });
    const sentinel = "PRIVATE_FIXTURE_SENTINEL";
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      const { action } = JSON.parse(String(init.body));
      if (action === "claim") {
        if (scenario === "transport") throw new Error(sentinel);
        if (scenario === "decode") return new Response(sentinel);
        return Response.json("lease");
      }
      if (action === "outcome")
        return scenario === "readback"
          ? new Response(sentinel)
          : Response.json(false);
      if (action === "restoration" && scenario === "quarantine")
        return Response.json(false);
      return Response.json(true);
    });
    const run = fixture.execute(
      "run",
      "iteration",
      new AbortController().signal,
      async () => "done",
    );
    if (scenario === "miss") {
      await expect(run).resolves.toEqual({ value: "done", missed: true });
    } else {
      await expect(run).rejects.toThrow(
        /^Could not verify the disposable test account\. Review the Journey before retrying\.$/,
      );
    }
    const convexClient = new ConvexHttpClient("https://some.convex.cloud");
    const update = vi.spyOn(convexClient, "mutation").mockResolvedValue(null);
    const recorder = createSuiteRunRecorder({
      convexClient,
      runId: "run",
      suiteId: "suite",
      fixture,
    });
    await recorder.finalize({ status: "completed" });
    expect(update).toHaveBeenCalledWith(
      "testSuites:updateTestSuiteRun",
      expect.objectContaining({
        status: scenario === "miss" ? "completed" : "failed",
      }),
    );
  },
);

it.each([false, true])(
  "offers only one task through MCP and verifies recovery (revoked: %s)",
  async (revoked) => {
    const site = "https://some.convex.site";
    const url = site + "/journey-fixture/v1";
    const key = "test-only-inspector-service-token";
    vi.stubEnv("CONVEX_HTTP_URL", site);
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", key);
    const pin = { serverId: "server", authorizationDigest: "a".repeat(64) };
    const fixture = hostedFixture(pin);
    const actions: string[] = [];
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      expect(input).toBe(url);
      expect(init.redirect).toBe("error");
      const body = String(init.body);
      expect(new Headers(init.headers).get("x-fixture-proof")).toBe(
        createHmac("sha256", key)
          .update("journey-fixture-v1:" + body)
          .digest("hex"),
      );
      const op = JSON.parse(body);
      expect(op).toMatchObject({
        runId: "run",
        iterationId: "iteration",
        authorizationDigest: pin.authorizationDigest,
      });
      actions.push(op.action);
      if (op.action === "claim") return Response.json("private-lease");
      expect(op.lease).toBe("private-lease");
      if (revoked && op.action === "complete_first")
        return new Response(null, { status: 403 });
      return Response.json(!revoked || op.action !== "outcome");
    });
    const manager = new MCPClientManager({});
    try {
      expect(() =>
        fixture.bind({ url: "https://external.invalid/" }),
      ).toThrow();
      expect(() =>
        fixture.bind({
          url,
          requestInit: { headers: { Authorization: "user" } },
        }),
      ).toThrow();
      const host = { clientInfo: { name: "reviewed", version: "1" }, mcpProtocolVersion: "2025-11-25" };
      expect(fixture.bind({ url, ...host })).toMatchObject(host);
      await manager.connectToServer(
        "server",
        fixture.bind({ url, requestInit: { headers: {} } }),
      );
      const inventory = await manager.listTools("server");
      expect(inventory.tools.map((t) => t.name)).toEqual(["complete_first"]);
      const execute = () =>
        fixture.execute(
          "run",
          "iteration",
          new AbortController().signal,
          async () => {
            const result = await manager.executeTool(
              "server",
              "complete_first",
              {},
            );
            expect(JSON.stringify(result)).not.toMatch(
              /private-lease|authorizationDigest|x-fixture-proof/,
            );
            return result;
          },
        );
      if (revoked) await expect(execute()).rejects.toThrow();
      else
        expect(await execute()).toMatchObject({
          missed: false,
          value: { content: [{ type: "text", text: "First task completed." }] },
        });
      await expect(execute()).rejects.toThrow();
      expect(actions).toEqual([
        "claim",
        "seed",
        "baseline",
        "authorize",
        "complete_first",
        "outcome",
        "restore",
        "restoration",
      ]);
    } finally {
      await manager.disconnectAllServers();
    }
  },
);
