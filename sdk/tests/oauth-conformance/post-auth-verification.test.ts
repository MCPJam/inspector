/**
 * Post-auth verification (`verification.listTools`, the CLI's `--verify-tools`)
 * against the lazy-auth fixture. Its authorization server revokes a client's
 * earlier access tokens on every refresh, and the checks refresh the token
 * (refresh rotation, S572, the 403 check): verification must use the sign-in
 * token before they do.
 */

import { afterEach, expect, it, vi } from "vitest";
import { OAuthConformanceTest } from "../../src/oauth-conformance/runner.js";
import type { OAuthConformanceConfig } from "../../src/oauth-conformance/types.js";
import * as operations from "../../src/operations.js";
import {
  startLazyAuthServer,
  type LazyAuthServer,
} from "../mock-servers/lazy-auth-server.js";
import { mintTestCertificate, trustingFetch } from "../support/events-tls.js";

const started: LazyAuthServer[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(started.splice(0).map((server) => server.close()));
});

/** The fixture over https, revoking earlier access tokens on every refresh. */
async function startFixture() {
  const certificate = mintTestCertificate();
  const server = await startLazyAuthServer({
    mode: "http401",
    autoApprove: true,
    tls: certificate,
    audienceBoundTokens: "enforced",
    revokeAccessTokensOnRefresh: true,
  });
  started.push(server);
  return { server, fetchFn: trustingFetch(certificate) };
}

/** A full 2025-11-25 run with the checks on. */
function runConformance(
  server: LazyAuthServer,
  fetchFn: typeof fetch,
  verification: OAuthConformanceConfig["verification"]
) {
  return new OAuthConformanceTest({
    serverUrl: server.url,
    protocolVersion: "2025-11-25",
    registrationStrategy: "dcr",
    auth: { mode: "headless" },
    allowPrivateNetwork: true,
    oauthConformanceChecks: true,
    verification,
    fetchFn,
    __suppressTelemetry: true,
  }).run();
}

/** The status of a `tools/list` sent to the server with `token`. */
async function listToolsStatus(
  server: LazyAuthServer,
  token: string | undefined,
  fetchFn: typeof fetch
): Promise<number> {
  const response = await fetchFn(server.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-11-25",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  await response.text();
  return response.status;
}

/** Refresh grants the fixture has answered so far. */
function refreshCount(server: LazyAuthServer): number {
  return server.requests.filter(
    (request) =>
      request.path === "/token" && request.oauth?.grantType === "refresh_token"
  ).length;
}

it("verifies with a live token when the checks' refreshes revoke earlier tokens", async () => {
  const { server, fetchFn } = await startFixture();

  // Stands in for verification's MCP client: it asks the fixture whether the
  // token it was given still works at the moment verification runs. The 403
  // check's own client goes through.
  const statuses: number[] = [];
  const verifiedTokens: (string | undefined)[] = [];
  const withEphemeralClient = operations.withEphemeralClient;
  vi.spyOn(operations, "withEphemeralClient").mockImplementation(
    async (config, fn, options) => {
      if (options?.serverId !== "__conformance_verify__") {
        return withEphemeralClient(config, fn, options);
      }
      const token = "accessToken" in config ? config.accessToken : undefined;
      verifiedTokens.push(token);
      const status = await listToolsStatus(server, token, fetchFn);
      statuses.push(status);
      return fn(
        {
          listTools: async () => {
            if (status !== 200) {
              throw new Error(`tools/list answered HTTP ${status}`);
            }
            return { tools: [] };
          },
        } as never,
        "__conformance_verify__"
      );
    }
  );

  const result = await runConformance(server, fetchFn, { listTools: true });
  const step = (id: string) => result.steps.find((entry) => entry.step === id);

  expect(statuses).toEqual([200]);
  expect(step("verify_list_tools")).toMatchObject({ status: "passed" });
  expect(result.verification?.listTools?.passed).toBe(true);
  // By the end of the run the checks' refreshes have revoked that token, so
  // it was verified before them.
  expect(await listToolsStatus(server, verifiedTokens[0], fetchFn)).toBe(401);
});

it("calls the tool with the sign-in token and refreshes for the profile check after the checks", async () => {
  const { server, fetchFn } = await startFixture();

  // Stands in for verification's MCP clients, for a server with a profile
  // tool. Every call first asks the fixture whether the client's token still
  // works, as the real request would. The 403 check's own client goes
  // through.
  const refreshesBeforeConnect: number[] = [];
  const withEphemeralClient = operations.withEphemeralClient;
  vi.spyOn(operations, "withEphemeralClient").mockImplementation(
    async (config, fn, options) => {
      if (options?.serverId !== "__conformance_verify__") {
        return withEphemeralClient(config, fn, options);
      }
      refreshesBeforeConnect.push(refreshCount(server));
      const token = "accessToken" in config ? config.accessToken : undefined;
      const authorize = async () => {
        const status = await listToolsStatus(server, token, fetchFn);
        if (status !== 200) throw new Error(`The server answered ${status}`);
      };
      return fn(
        {
          listTools: async () => {
            await authorize();
            return {
              tools: [
                {
                  name: "whoami",
                  _meta: { "openai/profile": true },
                  inputSchema: { type: "object" },
                },
                { name: "echo", inputSchema: { type: "object" } },
              ],
            };
          },
          executeTool: async (_serverId: string, name: string) => {
            await authorize();
            return name === "whoami"
              ? { structuredContent: { id: "user-1" } }
              : { content: [] };
          },
        } as never,
        "__conformance_verify__"
      );
    }
  );

  const result = await runConformance(server, fetchFn, {
    listTools: true,
    callTool: { name: "echo" },
  });
  const step = (id: string) => result.steps.find((entry) => entry.step === id);

  expect(step("verify_profile_stable")).toMatchObject({ status: "passed" });
  expect(step("verify_call_tool")).toMatchObject({ status: "passed" });
  expect(step("verify_profile_stable_after_refresh")).toMatchObject({
    status: "passed",
  });
  // Verification connected before any refresh, and the profile check's
  // refresh was the run's last, after every check's.
  expect(refreshCount(server)).toBeGreaterThan(1);
  expect(refreshesBeforeConnect).toEqual([0, refreshCount(server)]);
});
