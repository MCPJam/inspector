/**
 * Conformance and readiness grade the bytes on the wire, so a local app
 * refuses them for a sign-in that goes through the hosted proxy. The refusal
 * comes before any run is created.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexHttpClient } from "convex/browser";
import { Hono } from "hono";
import { pointAtSharedProxy } from "../../../utils/shared-sign-in-proxy.js";
import conformance from "../../mcp/conformance.js";
import { startHostedConformanceRun } from "../conformance-runs.js";
import {
  hostedReadinessTarget,
  readinessMcpHeaders,
} from "../readiness-runs.js";
import { resumeHostedReadinessRun } from "../readiness-resume.js";
import { failReadinessRun } from "../../../services/readiness/backend-client.js";
import { authorizedReviewerAccount } from "../reviewer-attempts.js";

vi.mock("../../../services/readiness/backend-client.js", async (original) => ({
  ...(await original<
    typeof import("../../../services/readiness/backend-client.js")
  >()),
  confirmReadinessLease: vi.fn(async () => "held"),
  failReadinessRun: vi.fn(async () => undefined),
}));

const authorized = {
  serverConfig: {
    transportType: "http",
    url: "https://mcp.example.test/mcp",
    useOAuth: true,
  },
  oauthDelivery: "hosted_proxy",
};
const refusal = expect.objectContaining({
  code: "FEATURE_NOT_SUPPORTED",
  message: expect.stringContaining("shared sign-in"),
});

beforeEach(() => {
  vi.stubEnv("CONVEX_URL", "https://backend.example.test");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("a check of a server whose shared token stays in MCPJam", () => {
  it("starts no conformance run", async () => {
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    await expect(
      startHostedConformanceRun({
        convexToken: "token",
        projectId: "p",
        serverId: "s",
        authorized,
      } as never),
    ).rejects.toEqual(refusal);
    expect(network).not.toHaveBeenCalled();
  });

  it("answers a retry with the conformance run it already started", async () => {
    vi.spyOn(ConvexHttpClient.prototype, "query").mockResolvedValue({
      _id: "run_9",
      status: "running",
    } as never);
    expect(
      await startHostedConformanceRun({
        convexToken: "token",
        projectId: "p",
        serverId: "s",
        externalRunId: "key",
        authorized,
      } as never),
    ).toMatchObject({ runId: "run_9", deduped: true });
  });

  it("ends a resumed readiness run instead of leaving it held", async () => {
    await expect(
      resumeHostedReadinessRun({
        convex: {
          mutation: async () => ({
            runId: "run_1",
            jobId: "job_1",
            projectId: "p",
            serverId: "s",
            serverUrl: authorized.serverConfig.url,
            options: {},
          }),
        },
        runId: "run_1",
        authorize: async () => authorized,
        translateError: (error: unknown) => error,
      } as never),
    ).rejects.toEqual(refusal);
    expect(failReadinessRun).toHaveBeenCalledExactlyOnceWith(
      { runId: "run_1", jobId: "job_1" },
      "server_unauthorized",
      expect.stringContaining("shared sign-in"),
    );
  });

  it("starts and resumes no readiness run", () => {
    expect(() => hostedReadinessTarget(authorized)).toThrow(refusal);
    expect(() => readinessMcpHeaders(authorized)).toThrow(refusal);
  });

  it("uses no reviewer account", async () => {
    expect(
      await authorizedReviewerAccount("acct", async () => authorized),
    ).toEqual({ missing: expect.stringContaining("shared sign-in") });
  });

  it.each([
    ["/connection-check", { protocolVersion: "auto" }],
    ["/protocol", {}],
    ["/apps", {}],
  ])("runs nothing on a local connection: %s", async (path, body) => {
    const config = pointAtSharedProxy(
      { url: "https://mcp.example.test/mcp" },
      { projectId: "p", serverId: "s", serverName: "S", connectionId: "a" },
      "bearer",
    );
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    const app = new Hono();
    app.use("*", async (c, next) => {
      Object.assign(c, {
        mcpClientManager: { getServerConfig: () => config },
      });
      await next();
    });
    app.route("/conformance", conformance);
    const response = await app.request(`/conformance${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ serverId: "S", ...body }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: "FEATURE_NOT_SUPPORTED",
      error: expect.stringContaining("shared sign-in"),
    });
    expect(network).not.toHaveBeenCalled();
  });
});
