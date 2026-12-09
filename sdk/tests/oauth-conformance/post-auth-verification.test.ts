/**
 * Post-auth verification (`verification.listTools`, the CLI's `--verify-tools`)
 * against the lazy-auth fixture. Its authorization server revokes a client's
 * earlier access tokens on every refresh, and the checks refresh the token
 * (refresh rotation, S572, the 403 check): verification must use the sign-in
 * token before they do.
 */

import { afterEach, expect, it, vi } from "vitest";
import { OAuthConformanceTest } from "../../src/oauth-conformance/runner.js";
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

it("verifies with a live token when the checks' refreshes revoke earlier tokens", async () => {
  const certificate = mintTestCertificate();
  const fetchFn = trustingFetch(certificate);
  const server = await startLazyAuthServer({
    mode: "http401",
    autoApprove: true,
    tls: certificate,
    audienceBoundTokens: "enforced",
    revokeAccessTokensOnRefresh: true,
  });
  started.push(server);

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

  const result = await new OAuthConformanceTest({
    serverUrl: server.url,
    protocolVersion: "2025-11-25",
    registrationStrategy: "dcr",
    auth: { mode: "headless" },
    allowPrivateNetwork: true,
    oauthConformanceChecks: true,
    verification: { listTools: true },
    fetchFn,
    __suppressTelemetry: true,
  }).run();
  const step = (id: string) => result.steps.find((entry) => entry.step === id);

  expect(statuses).toEqual([200]);
  expect(step("verify_list_tools")).toMatchObject({ status: "passed" });
  expect(result.verification?.listTools?.passed).toBe(true);
  // By the end of the run the checks' refreshes have revoked that token, so
  // it was verified before them.
  expect(await listToolsStatus(server, verifiedTokens[0], fetchFn)).toBe(401);
});
