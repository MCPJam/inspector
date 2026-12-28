/**
 * `oauth_refresh_token_rotation` against a real server: the lazy-auth
 * fixture rotates refresh tokens (or, with `rotateRefreshTokens: false`,
 * sends the same one back, or with `issueRefreshTokens: false`, none).
 */

import { createHash, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  REFRESH_ROTATION_CONFIDENTIAL_CLIENT,
  REFRESH_ROTATION_NOT_REQUIRED_2025_03_26,
  runRefreshTokenRotationCheck,
} from "../../src/oauth-conformance/checks/oauth-refresh-rotation.js";
import { FOREIGN_RESOURCE } from "../../src/oauth-conformance/checks/oauth-token-audience.js";
import { OAuthConformanceTest } from "../../src/oauth-conformance/runner.js";
import { normalizeOAuthConformanceConfig } from "../../src/oauth-conformance/validation.js";
import type { OAuthFlowState } from "../../src/oauth/state-machines/types.js";
import type { TrackedRequestFn } from "../../src/oauth-conformance/types.js";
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
    signal?: AbortSignal;
    customHeaders?: Record<string, string>;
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

/** A request function like the runner's: real HTTP, JSON body parsed. */
const tracked: TrackedRequestFn = async (request) => {
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: new URLSearchParams(request.body as Record<string, string>),
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: keep the text.
  }
  return {
    status: response.status,
    statusText: response.statusText,
    headers: Object.fromEntries(response.headers),
    body,
    ok: response.ok,
  };
};

/** A request function whose token endpoint answers 200 with `body`. */
function answering(body: unknown): TrackedRequestFn {
  return async () => ({
    status: 200,
    statusText: "OK",
    headers: {},
    body,
    ok: true,
  });
}

/** This check's refreshes: not the token audience check's, for another server. */
function refreshRequests(server: LazyAuthServer) {
  return server.requests.filter(
    (r) =>
      r.path === "/token" &&
      r.oauth?.grantType === "refresh_token" &&
      r.oauth.resource !== FOREIGN_RESOURCE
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
        trackedRequest: tracked,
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
        trackedRequest: tracked,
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
        config: configFor(server, version),
        state,
        trackedRequest: answering({
          access_token: "new-access",
          token_type: "Bearer",
        }),
      });
      expect(outcome.status).toBe("failed");
      expect(outcome.error?.message).toBe(
        "The refresh answer had no new refresh token. For a public client, the server must send a new refresh token with every refresh."
      );
      // The new access token is still handed back; the refresh token is kept.
      expect(outcome.refreshedTokens).toEqual({
        accessToken: "new-access",
        tokenType: "Bearer",
      });
    }
  );

  it("sends the refresh as a form, whatever the custom headers say", async () => {
    const server = await start();
    const state = await signIn(server);
    let sent: Record<string, string> | undefined;
    const outcome = await runRefreshTokenRotationCheck({
      config: configFor(server, "2025-11-25", {
        customHeaders: {
          "content-type": "application/json",
          "X-Gateway": "on",
        },
      }),
      state,
      trackedRequest: async (request) => {
        sent = request.headers;
        return tracked(request);
      },
    });
    expect(outcome.status).toBe("passed");
    // As the sign-in's token request: custom headers apply, but never over
    // the request's own Content-Type or Accept.
    expect(sent).toEqual({
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      "X-Gateway": "on",
    });
  });

  it("hands back the refreshed access token with its own type and lifetime", async () => {
    const server = await start();
    const state = await signIn(server);
    const outcome = await runRefreshTokenRotationCheck({
      config: configFor(server, "2025-11-25"),
      state,
      trackedRequest: answering({
        access_token: "a2",
        token_type: "Bearer",
        expires_in: 60,
        refresh_token: "r2",
      }),
    });
    expect(outcome.status).toBe("passed");
    expect(outcome.refreshedTokens).toEqual({
      accessToken: "a2",
      tokenType: "Bearer",
      expiresIn: 60,
      refreshToken: "r2",
    });
  });

  it.each(GRADED)(
    "S1: not applicable when sign-in gave no refresh token (%s)",
    async (version) => {
      const server = await start({ issueRefreshTokens: false });
      const state = await signIn(server);
      expect(state.refreshToken).toBeUndefined();
      const outcome = await runRefreshTokenRotationCheck({
        config: configFor(server, version),
        state,
        trackedRequest: tracked,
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
      trackedRequest: tracked,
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
      trackedRequest: tracked,
    });
    expect(outcome.status).toBe("passed");
  });

  it("not applicable on 2025-03-26, where rotation is only a SHOULD", async () => {
    const server = await start({ rotateRefreshTokens: false });
    const state = await signIn(server);
    const outcome = await runRefreshTokenRotationCheck({
      config: configFor(server, "2025-03-26"),
      state,
      trackedRequest: tracked,
    });
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
      error: { message: REFRESH_ROTATION_NOT_REQUIRED_2025_03_26 },
    });
    expect(refreshRequests(server)).toHaveLength(0);
  });

  // A 200 that is not a token response says nothing about rotation: a
  // sign-in page after a redirect, `{}`, or an error inside a 200.
  it.each([
    ["an HTML page", "<html><body>Sign in</body></html>"],
    ["an empty object", {}],
    ["an error inside a 200", { error: "invalid_grant" }],
    ["only a refresh token", { refresh_token: "r2" }],
  ])(
    "could not run when the 200 answer is %s, with no access token",
    async (_label, body) => {
      const server = await start();
      const state = await signIn(server);
      const outcome = await runRefreshTokenRotationCheck({
        config: configFor(server, "2025-11-25"),
        state,
        trackedRequest: answering(body),
      });
      expect(outcome).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
        error: {
          message:
            "The refresh answer had no access token, so MCPJam can't tell if the server rotates refresh tokens.",
        },
      });
      expect(outcome.refreshedTokens).toBeUndefined();
    }
  );

  it("W2: could not run when the token endpoint refuses the refresh", async () => {
    const server = await start();
    const state = await signIn(server);
    const outcome = await runRefreshTokenRotationCheck({
      config: configFor(server, "2025-11-25"),
      // Already spent: the server answers 400 invalid_grant.
      state: { ...state, refreshToken: "lrt_unknown" },
      trackedRequest: tracked,
    });
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: {
        message:
          "The token endpoint refused to refresh the token (HTTP 400, invalid_grant).",
      },
    });
    expect(outcome.refreshedTokens).toBeUndefined();
  });

  it("W2: could not run when the token endpoint never answers", async () => {
    const server = await start();
    const state = await signIn(server);
    const outcome = await runRefreshTokenRotationCheck({
      config: configFor(server, "2025-11-25"),
      state,
      // What the runner's request function throws at the step timeout.
      trackedRequest: async () => {
        throw new Error("Step timed out after 50ms");
      },
    });
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: {
        message: "The refresh request got no answer: Step timed out after 50ms",
      },
    });
  });

  it("stops at once when the run is cancelled during the refresh", async () => {
    const server = await start();
    const state = await signIn(server);
    const controller = new AbortController();
    const pending = runRefreshTokenRotationCheck({
      config: configFor(server, "2025-11-25", { signal: controller.signal }),
      state,
      trackedRequest: async () => {
        controller.abort(new Error("cancelled"));
        throw new Error("aborted");
      },
    });
    await expect(pending).rejects.toThrow("cancelled");
  });
});

describe("OAuthConformanceTest with refresh token rotation", () => {
  async function run(
    server: LazyAuthServer,
    protocolVersion: Version,
    extra: {
      scopes?: string;
      fetchFn?: typeof fetch;
      customHeaders?: Record<string, string>;
      registrationStrategy?: "dcr" | "preregistered";
      client?: { preregistered: { clientId: string; clientSecret?: string } };
      auth?: {
        mode: "client_credentials";
        clientId: string;
        clientSecret: string;
      };
    } = {}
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
    const { result, step } = await run(server, "2025-03-26");
    // Sign-in finished and the checks ran: the row is the check's own.
    expect(result.credentials?.refreshToken).toBeDefined();
    expect(result.steps.some((s) => s.step === "oauth_token_format")).toBe(
      true
    );
    expect(step).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
    expect(refreshRequests(server)).toHaveLength(0);
  });

  it("reports not-applicable on 2025-03-26 even when an earlier step fails", async () => {
    const server = await start();
    const { result, step } = await run(server, "2025-03-26", {
      scopes: "no_such_scope",
    });
    // An earlier step failed, so the checks never ran.
    expect(result.steps.some((s) => s.status === "failed")).toBe(true);
    expect(result.steps.some((s) => s.step === "oauth_token_format")).toBe(
      false
    );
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
        // The row carries its refresh exchange.
        expect(step?.httpAttempts).toHaveLength(1);
        expect(step?.http?.request.body).toMatchObject({
          grant_type: "refresh_token",
        });
        expect(step?.http?.response?.status).toBe(200);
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

    it("keeps the refreshed access token's own type and lifetime", async () => {
      const { server, fetchFn } = await startHttps();
      let refreshedAccessToken: string | undefined;
      // The refresh answer has a shorter lifetime and no token_type.
      const shortening: typeof fetch = async (input, init) => {
        const response = await fetchFn(input, init);
        const sent = String(init?.body ?? "");
        if (
          !sent.includes("grant_type=refresh_token") ||
          sent.includes(encodeURIComponent(FOREIGN_RESOURCE))
        ) {
          return response;
        }
        const body = await response.json();
        refreshedAccessToken = body.access_token;
        delete body.token_type;
        return Response.json(
          { ...body, expires_in: 60 },
          { status: response.status }
        );
      };
      const { result, step } = await run(server, "2025-11-25", {
        fetchFn: shortening,
      });
      expect(step?.status).toBe("passed");
      expect(refreshedAccessToken).toBeTruthy();
      expect(result.credentials?.accessToken).toBe(refreshedAccessToken);
      expect(result.credentials?.expiresIn).toBe(60);
      expect(result.credentials?.tokenType).toBeUndefined();
    });

    it("still refreshes with a form when a custom header asks for JSON", async () => {
      const { server, fetchFn } = await startHttps();
      const { step } = await run(server, "2025-11-25", {
        fetchFn,
        customHeaders: { "Content-Type": "application/json" },
      });
      expect(step).toMatchObject({ status: "passed" });
    });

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

    // The test server has no client_credentials grant, so the token step
    // fails. The client has a secret, so the rule never applied.
    it("reports not-applicable when a client_credentials run fails early", async () => {
      const { server, fetchFn } = await startHttps();
      const { result, step } = await run(server, "2025-11-25", {
        fetchFn,
        registrationStrategy: "preregistered",
        client: {
          preregistered: {
            clientId: "machine-client",
            clientSecret: "machine-secret",
          },
        },
        auth: {
          mode: "client_credentials",
          clientId: "machine-client",
          clientSecret: "machine-secret",
        },
      });
      expect(result.steps.some((s) => s.status === "failed")).toBe(true);
      expect(step).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
        error: { message: REFRESH_ROTATION_CONFIDENTIAL_CLIENT },
      });
    });
  });
});
