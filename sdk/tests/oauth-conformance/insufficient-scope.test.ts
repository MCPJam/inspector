/**
 * `oauth_insufficient_scope_403` against a real server: the lazy-auth
 * fixture issues tokens per grant, refreshes to a narrower scope, and answers
 * 403 (or, with `insufficientScopeStatus: 401`, the wrong 401) to a token
 * without the scope a tool needs.
 */

import { createHash, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  INSUFFICIENT_SCOPE_PROBE_MISSING,
  runInsufficientScopeCheck,
} from "../../src/oauth-conformance/checks/oauth-insufficient-scope.js";
import { OAuthConformanceTest } from "../../src/oauth-conformance/runner.js";
import type { OAuthInsufficientScopeProbe } from "../../src/oauth-conformance/types.js";
import { normalizeOAuthConformanceConfig } from "../../src/oauth-conformance/validation.js";
import type { OAuthFlowState } from "../../src/oauth/state-machines/types.js";
import {
  startLazyAuthServer,
  type LazyAuthServer,
  type LazyAuthServerOptions,
} from "../mock-servers/lazy-auth-server.js";

const started: LazyAuthServer[] = [];
afterEach(async () => {
  await Promise.all(started.splice(0).map((server) => server.close()));
});

async function start(
  options: Partial<LazyAuthServerOptions> = {}
): Promise<LazyAuthServer> {
  const server = await startLazyAuthServer({
    mode: "http401",
    autoApprove: true,
    ...options,
  });
  started.push(server);
  return server;
}

const REDIRECT_URI = "http://127.0.0.1:65531/callback";

/**
 * A real sign-in (DCR → authorize → code exchange) with both order scopes,
 * returned as the flow state the runner would hold afterwards.
 */
async function signIn(
  server: LazyAuthServer
): Promise<{ state: OAuthFlowState; grantedScope?: string }> {
  const prm = await (await fetch(server.resourceMetadataUrl)).json();
  const asMetadata = await (
    await fetch(`${server.origin}/.well-known/oauth-authorization-server`)
  ).json();
  const registration = await (
    await fetch(asMetadata.registration_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: "none",
      }),
    })
  ).json();
  const verifier = randomBytes(32).toString("base64url");
  const authorizeUrl = new URL(asMetadata.authorization_endpoint);
  for (const [key, value] of Object.entries({
    response_type: "code",
    client_id: registration.client_id,
    redirect_uri: REDIRECT_URI,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "s",
    resource: prm.resource,
    scope: "orders:read orders:write",
  })) {
    authorizeUrl.searchParams.set(key, value);
  }
  const authorize = await fetch(authorizeUrl, { redirect: "manual" });
  const code = new URL(
    authorize.headers.get("location") ?? ""
  ).searchParams.get("code");
  const token = await (
    await fetch(asMetadata.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: code ?? "",
        redirect_uri: REDIRECT_URI,
        client_id: registration.client_id,
        code_verifier: verifier,
        resource: prm.resource,
      }),
    })
  ).json();
  return {
    grantedScope: token.scope,
    state: {
      authorizationServerUrl: server.origin,
      authorizationServerMetadata: asMetadata,
      resourceMetadata: prm,
      clientId: registration.client_id,
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
    } as OAuthFlowState,
  };
}

function configFor(
  server: LazyAuthServer,
  probe: OAuthInsufficientScopeProbe | undefined,
  protocolVersion: "2025-11-25" | "2026-07-28" = "2025-11-25",
  overrides: {
    fetchFn?: typeof fetch;
    stepTimeout?: number;
    signal?: AbortSignal;
  } = {}
) {
  return normalizeOAuthConformanceConfig({
    serverUrl: server.url,
    protocolVersion,
    registrationStrategy: "dcr",
    auth: { mode: "headless" },
    insufficientScopeProbe: probe,
    ...overrides,
  });
}

/** The real fetch, except that the token endpoint answers `respond()`. */
function withTokenAnswer(respond: () => Response | Promise<Response>) {
  return ((input, init) =>
    String(input instanceof Request ? input.url : input).endsWith("/token")
      ? Promise.resolve(respond())
      : fetch(input, init)) as typeof fetch;
}

/**
 * The real fetch, except that the first MCP request answers `status`, as a
 * server that checks the scope on every request refuses at connect.
 */
function refusingFirstMcpRequest(status: number) {
  let refused = false;
  return ((input, init) => {
    if (!refused && String(init?.body ?? "").includes('"jsonrpc"')) {
      refused = true;
      return Promise.resolve(new Response(null, { status }));
    }
    return fetch(input, init);
  }) as typeof fetch;
}

const CANCEL = { toolName: "cancel_order", scope: "orders:write" };

describe("runInsufficientScopeCheck", () => {
  it.each(["2025-11-25", "2026-07-28"] as const)(
    "passes when the server answers 403 (%s)",
    async (version) => {
      const server = await start();
      const { state, grantedScope } = await signIn(server);
      const outcome = await runInsufficientScopeCheck({
        config: configFor(server, CANCEL, version),
        state,
        grantedScope,
      });
      expect(outcome).toMatchObject({ status: "passed" });
      expect(outcome.error).toBeUndefined();

      // The refresh asked for the narrower scope, and the call carried it.
      const refresh = server.requests.find(
        (r) => r.path === "/token" && r.oauth?.grantType === "refresh_token"
      );
      expect(refresh?.oauth?.scope).toBe("orders:read");
      const call = server.requests.find((r) => r.toolName === "cancel_order");
      expect(call?.status).toBe(403);
    }
  );

  it("fails when the server answers 401", async () => {
    const server = await start({ insufficientScopeStatus: 401 });
    const { state, grantedScope } = await signIn(server);
    const outcome = await runInsufficientScopeCheck({
      config: configFor(server, CANCEL),
      state,
      grantedScope,
    });
    expect(outcome.status).toBe("failed");
    expect(outcome.error?.message).toContain("HTTP 401");
  });

  // The message names whichever request was refused: the client may probe
  // with `server/discover` before `initialize`.
  it.each([
    [403, "passed", undefined],
    [401, "failed", /^The server answered HTTP 401 to "[^"]+" with a valid/],
  ] as const)(
    "grades a %i at connect like one to the tool call",
    async (status, grade, message) => {
      const server = await start();
      const { state, grantedScope } = await signIn(server);
      const outcome = await runInsufficientScopeCheck({
        config: configFor(server, CANCEL, "2025-11-25", {
          fetchFn: refusingFirstMcpRequest(status),
        }),
        state,
        grantedScope,
      });
      expect(outcome.status).toBe(grade);
      expect(outcome.error?.message).toEqual(
        message ? expect.stringMatching(message) : undefined
      );
      expect(server.requests.some((r) => r.rpcMethod === "tools/call")).toBe(
        false
      );
    }
  );

  it("keeps the refresh token the server rotated in", async () => {
    const server = await start();
    const { state, grantedScope } = await signIn(server);
    const outcome = await runInsufficientScopeCheck({
      config: configFor(server, CANCEL),
      state,
      grantedScope,
    });
    expect(outcome.rotatedRefreshToken).toBeTruthy();
    expect(outcome.rotatedRefreshToken).not.toBe(state.refreshToken);
  });

  it.each([
    [undefined],
    [{ toolName: "cancel_order" }],
    [{ scope: "orders:write" }],
  ])(
    "skips as not applicable without a tool and a scope (%j)",
    async (probe) => {
      const server = await start();
      const { state, grantedScope } = await signIn(server);
      const outcome = await runInsufficientScopeCheck({
        config: configFor(server, probe),
        state,
        grantedScope,
      });
      expect(outcome).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
        error: { message: INSUFFICIENT_SCOPE_PROBE_MISSING },
      });
      expect(INSUFFICIENT_SCOPE_PROBE_MISSING).toBe(
        "Pick a tool and a scope to leave out to run this check."
      );
    }
  );

  it("skips as not applicable when the tool works without the scope", async () => {
    const server = await start();
    const { state, grantedScope } = await signIn(server);
    const outcome = await runInsufficientScopeCheck({
      config: configFor(server, {
        toolName: "list_products",
        scope: "orders:write",
      }),
      state,
      grantedScope,
    });
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  it("could not run when the tool call fails for another reason", async () => {
    const server = await start();
    const { state, grantedScope } = await signIn(server);
    const outcome = await runInsufficientScopeCheck({
      config: configFor(server, {
        toolName: "no_such_tool",
        scope: "orders:write",
      }),
      state,
      grantedScope,
    });
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
  });

  it("could not run without a refresh token", async () => {
    const server = await start({ issueRefreshTokens: false });
    const { state, grantedScope } = await signIn(server);
    const outcome = await runInsufficientScopeCheck({
      config: configFor(server, CANCEL),
      state,
      grantedScope,
    });
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: { message: expect.stringContaining("no refresh token") },
    });
  });

  it("could not run when the token never had the scope", async () => {
    const server = await start();
    const { state } = await signIn(server);
    const outcome = await runInsufficientScopeCheck({
      config: configFor(server, CANCEL),
      state,
      grantedScope: "orders:read",
    });
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
  });

  it.each([
    ["null", "null"],
    ["no access token", JSON.stringify({ token_type: "Bearer" })],
    [
      "a scope that is not a string",
      JSON.stringify({ access_token: "t", scope: ["orders:read"] }),
    ],
  ])(
    "could not run, and calls no tool, when the token answer is %s",
    async (_name, body) => {
      const server = await start();
      const { state, grantedScope } = await signIn(server);
      const outcome = await runInsufficientScopeCheck({
        config: configFor(server, CANCEL, "2025-11-25", {
          fetchFn: withTokenAnswer(
            () =>
              new Response(body, {
                status: 200,
                headers: { "Content-Type": "application/json" },
              })
          ),
        }),
        state,
        grantedScope,
      });
      expect(outcome).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
      expect(server.requests.some((r) => r.rpcMethod === "tools/call")).toBe(
        false
      );
    }
  );

  it("stops at once when the run is cancelled during the token request", async () => {
    const server = await start();
    const { state, grantedScope } = await signIn(server);
    const run = new AbortController();
    const started = Date.now();
    const check = runInsufficientScopeCheck({
      config: configFor(server, CANCEL, "2025-11-25", {
        // Ignores its signal, as a caller's own fetch may.
        fetchFn: withTokenAnswer(() => new Promise<Response>(() => {})),
        stepTimeout: 10_000,
        signal: run.signal,
      }),
      state,
      grantedScope,
    });
    setTimeout(() => run.abort(), 20);
    await expect(check).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("could not run when the token endpoint never answers", async () => {
    const server = await start();
    const { state, grantedScope } = await signIn(server);
    const outcome = await runInsufficientScopeCheck({
      config: configFor(server, CANCEL, "2025-11-25", {
        // Ignores its signal, as a caller's own fetch may.
        fetchFn: withTokenAnswer(() => new Promise<Response>(() => {})),
        stepTimeout: 50,
      }),
      state,
      grantedScope,
    });
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: { message: expect.stringContaining("did not answer") },
    });
  });
});

describe("OAuthConformanceTest with the insufficient-scope probe", () => {
  // 2025-03-26 predates RFC 9728's https rule, so the plain-HTTP fixture can
  // carry a whole run.
  async function run(server: LazyAuthServer, scopes?: string) {
    const result = await new OAuthConformanceTest({
      serverUrl: server.url,
      protocolVersion: "2025-03-26",
      registrationStrategy: "dcr",
      auth: { mode: "headless" },
      allowPrivateNetwork: true,
      oauthConformanceChecks: true,
      insufficientScopeProbe: CANCEL,
      ...(scopes ? { scopes } : {}),
      __suppressTelemetry: true,
    }).run();
    return result.steps.find((s) => s.step === "oauth_insufficient_scope_403");
  }

  it("grades the check after a full sign-in", async () => {
    const server = await start();
    expect(await run(server)).toMatchObject({ status: "passed" });
  });

  it("reports could-not-run when an earlier step fails", async () => {
    const server = await start();
    expect(await run(server, "no_such_scope")).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: {
        message:
          "An earlier step failed, so this check did not run. Fix that step and run again.",
      },
    });
  });
});
