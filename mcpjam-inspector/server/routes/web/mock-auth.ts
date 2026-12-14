/**
 * A mock's authorization server on the hosted Inspector: the two discovery
 * documents and the issuer under `/api/web/mock-auth/<mock>`. The backend holds
 * the state and makes every check (`services/mock/auth-backend.ts`); these
 * routes add the browser's half: the binding cookie from authorize to consent,
 * and CORS where browser clients call.
 *
 * Mounted ahead of the app's middleware, so no request here is logged or
 * traced (the bodies carry codes, verifiers, secrets and tokens) and the
 * global origin check stays off the CORS endpoints; consent checks the origin
 * itself. A local Inspector serves none of it (D12).
 */
import { Hono, type Context, type Next } from "hono";
import { bodyLimit } from "hono/body-limit";
import { generateCookie, getCookie, setCookie } from "hono/cookie";
import { cors } from "hono/cors";
import {
  activeMockAuthUrls,
  authorizationServerMetadata,
  mockAuthFaultDelayMs,
  mockResourceMetadataAt,
  type MockAuthSettings,
  type MockAuthUrls,
} from "@mcpjam/sdk/mocks";
import { HOSTED_MODE, MCPJAM_HOSTED_ORIGIN } from "../../config.js";
import { bearerAuthMiddleware } from "../../middleware/bearer-auth.js";
import { chargeMockDoorSource } from "../../middleware/mock-door-source-limit.js";
import { isAllowedRequestOrigin } from "../../middleware/origin-validation.js";
import { callMockAuth, type MockAuthAnswer, type MockAuthEndpoint } from "../../services/mock/auth-backend.js";
import { digestOf } from "../../services/mock/backend.js";
import { descriptorSettings, mockSignInUrls, signInDescriptor } from "../../services/mock/sign-in-descriptor.js";
import { mockRouteAddress } from "../../../shared/mock-address.js";
import { buildConvexAuthHeaders, callerContextFromHono } from "./auth.js";

const ISSUER = "/api/web/mock-auth/:mockId";
const MOCK_AUTH_PATHS =
  /^\/(?:\.well-known\/oauth-protected-resource\/api\/web\/mock-mcp\/[^/]+|\.well-known\/oauth-authorization-server\/api\/web\/mock-auth\/[^/]+(?:\/moved)?|api\/web\/mock-auth\/[^/]+\/(?:register|authorize|consent|token|revoke))$/;
/** The binding lives as long as the pending request it binds. */
const BINDING_LIFE_SECONDS = 600;
const NO_STORE = { "cache-control": "no-store" };

type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj => (typeof value === "object" && value !== null ? (value as Obj) : {});
const text = (value: unknown) => (typeof value === "string" ? value : "");

const oauthError = (status: number, error: string, description: string, headers: Record<string, string> = {}) =>
  Response.json({ error, error_description: description }, { status, headers: { ...NO_STORE, ...headers } });

const unavailable = () =>
  oauthError(503, "temporarily_unavailable", "MCPJam could not reach this mock's sign-in just now. Try again in a moment.");

/** The backend's answer as the client gets it, with the headers a client reads. */
function relay(answer: MockAuthAnswer, added: Record<string, string> = {}): Response {
  const headers = new Headers({ ...NO_STORE, ...added });
  for (const name of ["cache-control", "pragma", "www-authenticate", "retry-after"]) {
    const value = answer.headers.get(name);
    if (value) headers.set(name, value);
  }
  return Response.json(answer.body, { status: answer.status, headers });
}

async function ask(endpoint: MockAuthEndpoint, body: Obj, headers?: Record<string, string>) {
  try {
    return await callMockAuth(endpoint, body, headers);
  } catch {
    return undefined; // `callMockAuth` logged it; the caller answers 503
  }
}
const pass = async (endpoint: MockAuthEndpoint, body: Obj, headers?: Record<string, string>) => {
  const answer = await ask(endpoint, body, headers);
  return answer ? relay(answer) : unavailable();
};

/** Query or form fields; a field sent twice stays a list, which the backend refuses. */
const fields = (all: Record<string, string[]>) =>
  Object.fromEntries(Object.entries(all).map(([name, values]) => [name, values.length === 1 ? values[0] : values]));

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined; // the backend refuses a missing body by name
  }
}

const mockIdOf = (c: Context) => c.req.param("mockId") ?? "";
/** One cookie per pending request, so two sign-ins in one browser do not clobber each other. */
const bindingCookie = (requestId: string) => `mcpjam-mock-auth-${digestOf(requestId).slice(0, 16)}`;
const bindingOf = (c: Context, requestId: string) => (requestId ? getCookie(c, bindingCookie(requestId), "host") : undefined);

const browserMismatch = () =>
  Response.json(
    {
      code: "FORBIDDEN",
      message: "This sign-in was started in another browser. Start it again from your client.",
      details: { reason: "browser_mismatch" },
    },
    { status: 403, headers: NO_STORE },
  );

const mockAuth = new Hono();

const anyOrigin = cors({
  origin: "*",
  allowMethods: ["GET", "POST", "OPTIONS"],
  allowHeaders: ["Authorization", "Content-Type", "MCP-Protocol-Version"],
  maxAge: 600,
});
for (const path of ["/.well-known/*", `${ISSUER}/register`, `${ISSUER}/token`, `${ISSUER}/revoke`]) {
  mockAuth.use(path, anyOrigin);
}

mockAuth.use("*", async (c, next) => {
  if (!HOSTED_MODE) {
    const mockId = decodeURIComponent(/\/mock-(?:mcp|auth)\/([^/]+)/.exec(c.req.path)?.[1] ?? "");
    const address = mockRouteAddress(MCPJAM_HOSTED_ORIGIN, mockId);
    return oauthError(404, "not_found", `Sign-in to mock servers is served only by MCPJam's hosted app. Connect to ${address} instead.`);
  }
  const waitMs = chargeMockDoorSource(c);
  if (waitMs === null) return next();
  const retryAfter = String(Math.max(1, Math.ceil(waitMs / 1000)));
  return oauthError(429, "temporarily_unavailable", "Too many requests from this address. Wait a minute, then try again.", {
    "retry-after": retryAfter,
  });
});

const limitBody = bodyLimit({
  maxSize: 16 * 1024,
  onError: () => oauthError(413, "invalid_request", "The request body is too large."),
});

/** The mock's sign-in settings and addresses, or the response that ends the request. */
async function signInSettings(
  mockId: string,
): Promise<{ settings: MockAuthSettings; urls: MockAuthUrls } | Response> {
  let descriptor: Awaited<ReturnType<typeof signInDescriptor>>;
  try {
    descriptor = await signInDescriptor(mockId);
  } catch {
    return unavailable(); // the read logged why
  }
  const urls = mockSignInUrls(mockId);
  if (!descriptor?.signIn) return oauthError(404, "not_found", "No mock at this address asks for sign-in.");
  return urls ? { settings: descriptorSettings(descriptor), urls } : unavailable();
}

const noDocument = () => oauthError(404, "not_found", "This mock serves no metadata at this address.");

/**
 * The discovery documents, built by the SDK from the backend's descriptor. The
 * metadata faults decide which address serves each: `no-resource-metadata`,
 * `metadata-only-in-header` and `authorization-server-moved`.
 */
mockAuth.get("/.well-known/oauth-protected-resource/api/web/mock-mcp/:mockId", async (c) => {
  const found = await signInSettings(mockIdOf(c));
  if (found instanceof Response) return found;
  const document = mockResourceMetadataAt(found.settings, found.urls, c.req.url);
  return document ? Response.json(document) : noDocument();
});
for (const path of ["", "/moved"]) {
  mockAuth.get(`/.well-known/oauth-authorization-server/api/web/mock-auth/:mockId${path}`, async (c) => {
    const found = await signInSettings(mockIdOf(c));
    if (found instanceof Response) return found;
    const { settings, urls } = found;
    const active = new URL(activeMockAuthUrls(settings, urls).authorizationServerMetadata).pathname;
    if (c.req.path !== active) return noDocument();
    return Response.json(authorizationServerMetadata(settings, urls, { revocation: true }));
  });
}

mockAuth.post(`${ISSUER}/register`, limitBody, async (c) =>
  pass("register", { mockId: mockIdOf(c), metadata: await readJson(c) }),
);

mockAuth.get(`${ISSUER}/authorize`, async (c) => {
  const mockId = mockIdOf(c);
  const answer = await ask("authorize", { mockId, params: fields(c.req.queries()) });
  if (!answer) return unavailable();
  const body = obj(answer.body);
  const requestId = text(body.requestId);
  if (answer.status === 200 && body.status === "consent" && requestId && text(body.bindingNonce)) {
    // Only this browser can finish the sign-in: consent reads the nonce back from here.
    setCookie(c, bindingCookie(requestId), text(body.bindingNonce), {
      prefix: "host",
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
      maxAge: BINDING_LIFE_SECONDS,
    });
    return c.redirect(`/mock-consent?mock=${encodeURIComponent(mockId)}&request=${encodeURIComponent(requestId)}`, 302);
  }
  if (answer.status === 200 && body.status === "redirect" && URL.canParse(text(body.location))) {
    return c.redirect(text(body.location), 302);
  }
  // Never a redirect: a bad client or redirect URI must not send the browser anywhere (RFC 6749 §4.1.2.1).
  const description = text(body.error_description) || "MCPJam refused this sign-in request.";
  return new Response(`This sign-in can't continue. ${description}`, {
    status: answer.status === 200 ? 400 : answer.status,
    headers: { ...NO_STORE, "content-type": "text/plain; charset=utf-8" },
  });
});

/** Same origin only, and a signed-in person: the consent page sends the person's MCPJam bearer. */
async function consentCaller(c: Context, next: Next) {
  const origin = c.req.header("origin");
  if (origin && !isAllowedRequestOrigin(origin)) {
    return Response.json({ code: "FORBIDDEN", message: `Request origin not allowed: ${origin}.` }, { status: 403 });
  }
  return bearerAuthMiddleware(c, next);
}
const personHeaders = (c: Context) =>
  buildConvexAuthHeaders(callerContextFromHono(c), text(c.req.header("authorization")).replace(/^Bearer\s+/i, ""));

mockAuth.get(`${ISSUER}/consent`, consentCaller, async (c) => {
  const requestId = c.req.query("request") ?? "";
  const bindingNonce = bindingOf(c, requestId);
  if (!bindingNonce) return browserMismatch();
  return pass("consent/read", { mockId: mockIdOf(c), requestId, bindingNonce }, personHeaders(c));
});

mockAuth.post(`${ISSUER}/consent`, limitBody, consentCaller, async (c) => {
  const { request, decision, identity, realAccountId } = obj(await readJson(c));
  const requestId = text(request);
  const bindingNonce = bindingOf(c, requestId);
  if (!bindingNonce) return browserMismatch();
  const answer = await ask(
    "consent/decide",
    { mockId: mockIdOf(c), requestId, bindingNonce, decision, identity, ...(realAccountId !== undefined && { realAccountId }) },
    personHeaders(c),
  );
  if (!answer) return unavailable();
  // Decided: the binding has done its work.
  const spent = generateCookie(bindingCookie(requestId), "", { prefix: "host", path: "/", secure: true, maxAge: 0 });
  return relay(answer, answer.status === 200 ? { "set-cookie": spent } : {});
});

mockAuth.post(`${ISSUER}/:endpoint{token|revoke}`, limitBody, async (c) => {
  if (!c.req.header("content-type")?.toLowerCase().startsWith("application/x-www-form-urlencoded")) {
    return oauthError(400, "invalid_request", "Send the request as application/x-www-form-urlencoded.");
  }
  const form = new URLSearchParams(await c.req.text());
  const authorization = c.req.header("authorization");
  const endpoint = c.req.param("endpoint") === "token" ? "token" : "revoke";
  await slowTokenDelay(mockIdOf(c), endpoint);
  return pass(endpoint, {
    mockId: mockIdOf(c),
    params: fields(Object.fromEntries([...new Set(form.keys())].map((name) => [name, form.getAll(name)]))),
    // A secret-bearing client may authenticate with HTTP Basic; the backend checks it.
    ...(authorization && { authorization }),
  });
});

/** `slow-token` holds the token endpoint's answer; it never changes what the answer says. */
async function slowTokenDelay(mockId: string, endpoint: "token" | "revoke"): Promise<void> {
  if (endpoint !== "token") return;
  const found = await signInSettings(mockId);
  const ms = found instanceof Response ? 0 : mockAuthFaultDelayMs(found.settings, endpoint);
  if (ms > 0) await new Promise((done) => setTimeout(done, ms));
}

/** Serves the paths above ahead of every middleware registered after this call. */
export function mountMockAuthEndpoints(app: Hono): void {
  app.use("*", async (c, next) => (MOCK_AUTH_PATHS.test(c.req.path) ? mockAuth.fetch(c.req.raw, c.env) : next()));
}
