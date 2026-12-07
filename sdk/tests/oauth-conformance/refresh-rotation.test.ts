/**
 * `oauth_refresh_token_rotation` against a real server: the lazy-auth
 * fixture rotates refresh tokens (or, with `rotateRefreshTokens: false`,
 * sends the same one back, or with `issueRefreshTokens: false`, none).
 */

import { createHash, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  REFRESH_ROTATION_NOT_REQUIRED_2025_03_26,
  runRefreshTokenRotationCheck,
} from "../../src/oauth-conformance/checks/oauth-refresh-rotation.js";
import { OAuthConformanceTest } from "../../src/oauth-conformance/runner.js";
import { normalizeOAuthConformanceConfig } from "../../src/oauth-conformance/validation.js";
import type { OAuthFlowState } from "../../src/oauth/state-machines/types.js";
import {
  startLazyAuthServer,
  type LazyAuthServer,
  type LazyAuthServerOptions,
} from "../mock-servers/lazy-auth-server.js";
import { mintTestCertificate, trustingFetch } from "../support/events-tls.js";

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
const GRADED = ["2025-06-18", "2025-11-25", "2026-07-28"] as const;
type Version = "2025-03-26" | (typeof GRADED)[number];

/** A real public-client sign-in (DCR → authorize → code exchange). */
async function signIn(server: LazyAuthServer): Promise<OAuthFlowState> {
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
    scope: "orders:read",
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
    authorizationServerUrl: server.origin,
    authorizationServerMetadata: asMetadata,
    resourceMetadata: prm,
    clientId: registration.client_id,
    tokenEndpointAuthMethod: "none",
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
  } as OAuthFlowState;
}

function configFor(
  server: LazyAuthServer,
  protocolVersion: Version,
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

function refreshRequests(server: LazyAuthServer) {
  return server.requests.filter(
    (r) => r.path === "/token" && r.oauth?.grantType === "refresh_token"
  );
}

describe("runRefreshTokenRotationCheck", () => {
  it.each(GRADED)(
    "P1: passes when the refresh returns a new refresh token (%s)",
    async (version) => {
      const server = await start();
      const state = await signIn(server);
      const outcome = await runRefreshTokenRotationCheck({
        config: configFor(server, version),
        state,
      });
      expect(outcome).toMatchObject({ status: "passed" });
      expect(outcome.error).toBeUndefined();
      expect(refreshRequests(server)).toHaveLength(1);
      // The run gets the new tokens back, and they work.
      expect(outcome.refreshedTokens?.refreshToken).toBeTruthy();
      expect(outcome.refreshedTokens?.refreshToken).not.toBe(
        state.refreshToken
      );
      expect(outcome.refreshedTokens?.accessToken).toBeTruthy();
    }
  );

  it.each(GRADED)(
    "F1: fails when the refresh returns the same refresh token (%s)",
    async (version) => {
      const server = await start({ rotateRefreshTokens: false });
      const state = await signIn(server);
      const outcome = await runRefreshTokenRotationCheck({
        config: configFor(server, version),
        state,
      });
      expect(outcome.status).toBe("failed");
      expect(outcome.skipReason).toBeUndefined();
      expect(outcome.error?.message).toBe(
        "The server sent back the same refresh token. For a public client, it must send a new refresh token with every refresh."
      );
    }
  );

  it.each(GRADED)(
    "F2: fails when the refresh answer has no refresh token (%s)",
    async (version) => {
      const server = await start();
      const state = await signIn(server);
      const outcome = await runRefreshTokenRotationCheck({
        config: configFor(server, version, {
          fetchFn: withTokenAnswer(() =>
            Response.json({
              access_token: "new-access",
              token_type: "Bearer",
            })
          ),
        }),
        state,
      });
      expect(outcome.status).toBe("failed");
      expect(outcome.error?.message).toBe(
        "The refresh answer had no new refresh token. For a public client, the server must send a new refresh token with every refresh."
      );
      // The new access token is still handed back; the refresh token is kept.
      expect(outcome.refreshedTokens).toEqual({ accessToken: "new-access" });
    }
  );

  it.each(GRADED)(
    "S1: not applicable when sign-in gave no refresh token (%s)",
    async (version) => {
      const server = await start({ issueRefreshTokens: false });
      const state = await signIn(server);
      expect(state.refreshToken).toBeUndefined();
      const outcome = await runRefreshTokenRotationCheck({
        config: configFor(server, version),
        state,
      });
      expect(outcome).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
      });
      expect(refreshRequests(server)).toHaveLength(0);
    }
  );

  it("S1: not applicable for a confidential client", async () => {
    const server = await start();
    const state = await signIn(server);
    const outcome = await runRefreshTokenRotationCheck({
      config: configFor(server, "2025-11-25"),
      state: {
        ...state,
        clientSecret: "secret",
        tokenEndpointAuthMethod: "client_secret_post",
      },
    });
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
    expect(refreshRequests(server)).toHaveLength(0);
  });

  it("a secret sent with auth method none still counts as a public client", async () => {
    const server = await start();
    const state = await signIn(server);
    const outcome = await runRefreshTokenRotationCheck({
      config: configFor(server, "2025-11-25"),
      state: { ...state, clientSecret: "unused" },
    });
    expect(outcome.status).toBe("passed");
  });

  it("not applicable on 2025-03-26, where rotation is only a SHOULD", async () => {
    const server = await start({ rotateRefreshTokens: false });
    const state = await signIn(server);
    const outcome = await runRefreshTokenRotationCheck({
      config: configFor(server, "2025-03-26"),
      state,
    });
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
      error: { message: REFRESH_ROTATION_NOT_REQUIRED_2025_03_26 },
    });
    expect(refreshRequests(server)).toHaveLength(0);
  });

  it("W2: could not run when the token endpoint refuses the refresh", async () => {
    const server = await start();
    const state = await signIn(server);
    const outcome = await runRefreshTokenRotationCheck({
      config: configFor(server, "2025-11-25"),
      // Already spent: the server answers 400 invalid_grant.
      state: { ...state, refreshToken: "lrt_unknown" },
    });
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(outcome.error?.message).toMatch(
      /^The token endpoint refused to refresh the token: /
    );
    expect(outcome.refreshedTokens).toBeUndefined();
  });

  it("W2: could not run when the token endpoint never answers", async () => {
    const server = await start();
    const state = await signIn(server);
    const outcome = await runRefreshTokenRotationCheck({
      config: configFor(server, "2025-11-25", {
        stepTimeout: 50,
        fetchFn: withTokenAnswer(() => new Promise<Response>(() => {})),
      }),
      state,
    });
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(outcome.error?.message).toMatch(/did not answer the refresh/);
  });

  it("stops at once when the run is cancelled during the refresh", async () => {
    const server = await start();
    const state = await signIn(server);
    const controller = new AbortController();
    const pending = runRefreshTokenRotationCheck({
      config: configFor(server, "2025-11-25", {
        signal: controller.signal,
        fetchFn: withTokenAnswer(() => new Promise<Response>(() => {})),
      }),
      state,
    });
    controller.abort(new Error("cancelled"));
    await expect(pending).rejects.toThrow();
  });
});

describe("OAuthConformanceTest with refresh token rotation", () => {
  async function run(
    server: LazyAuthServer,
    protocolVersion: Version,
    extra: { scopes?: string; fetchFn?: typeof fetch } = {}
  ) {
    const result = await new OAuthConformanceTest({
      serverUrl: server.url,
      protocolVersion,
      registrationStrategy: "dcr",
      auth: { mode: "headless" },
      allowPrivateNetwork: true,
      oauthConformanceChecks: true,
      ...extra,
      __suppressTelemetry: true,
    }).run();
    return {
      result,
      step: result.steps.find((s) => s.step === "oauth_refresh_token_rotation"),
    };
  }

  // 2025-03-26 predates RFC 9728's https rule, so plain HTTP carries a run.
  it("reports not-applicable after a full 2025-03-26 sign-in", async () => {
    const server = await start();
    const { step } = await run(server, "2025-03-26");
    expect(step).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
    expect(refreshRequests(server)).toHaveLength(0);
  });

  it("reports not-applicable on 2025-03-26 even when an earlier step fails", async () => {
    const server = await start();
    const { step } = await run(server, "2025-03-26", {
      scopes: "no_such_scope",
    });
    expect(step).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  describe("over https", () => {
    async function startHttps(options: Partial<LazyAuthServerOptions> = {}) {
      const certificate = mintTestCertificate();
      const server = await start({ tls: certificate, ...options });
      return { server, fetchFn: trustingFetch(certificate) };
    }

    it.each(GRADED)(
      "grades the check after a full sign-in and keeps the new tokens (%s)",
      async (version) => {
        const { server, fetchFn } = await startHttps();
        const { result, step } = await run(server, version, { fetchFn });
        expect(step).toMatchObject({ status: "passed" });
        // The rotated refresh token is the one the run hands back, and it
        // still works: the old one is spent.
        const kept = result.credentials?.refreshToken;
        expect(kept).toBeTruthy();
        const issued = refreshRequests(server);
        expect(issued).toHaveLength(1);
        const again = await fetchFn(`${server.origin}/token`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: kept as string,
            client_id: result.credentials?.clientId ?? "",
          }),
        });
        expect(again.status).toBe(200);
      }
    );

    it("fails after a full sign-in when the server does not rotate", async () => {
      const { server, fetchFn } = await startHttps({
        rotateRefreshTokens: false,
      });
      const { result, step } = await run(server, "2025-11-25", { fetchFn });
      expect(step?.status).toBe("failed");
      expect(result.outcome).toBe("failed");
    });

    it("W1: reports could-not-run when an earlier step fails", async () => {
      const { server, fetchFn } = await startHttps();
      const { step } = await run(server, "2025-11-25", {
        fetchFn,
        scopes: "no_such_scope",
      });
      expect(step).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
        error: {
          message:
            "An earlier step failed, so this check did not run. Fix that step and run again.",
        },
      });
    });
  });
});
