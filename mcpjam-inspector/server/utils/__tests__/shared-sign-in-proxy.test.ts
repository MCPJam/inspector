/**
 * The local end of the shared sign-in proxy: what a local app does when the
 * backend answers that an account's token stays in MCPJam.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ownSignInFacts } from "../../services/mock/sign-in-capture.js";
import { Hono } from "hono";
import type { HttpServerConfig } from "@mcpjam/sdk";
import { SHARED_SIGN_IN_PROXY_HEADER } from "../../../shared/shared-sign-in-proxy.js";
import {
  latestLocalBearer,
  rememberLocalBearer,
  rememberLocalBearerMiddleware,
  resetLocalBearers,
} from "../latest-local-bearer.js";
import {
  executeLocalServerConnect,
  resolveLocalServerForConnect,
} from "../local-server-resolver.js";
import {
  assertCheckable,
  isSharedProxyConnection,
  serverAddressOf,
  sharedProxyFailure,
} from "../shared-sign-in-proxy.js";

const HOSTED = "https://hosted.example.test";
const SERVER_URL = "https://mcp.example.test/mcp";
const PROXY_URL = `${HOSTED}/api/web/shared-mcp/p1/s1/acct1`;

/** An unsigned access token: the local app only reads its claims. */
function jwt(sub: string, exp: number) {
  const part = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none" })}.${part({ iss: "https://auth.test", sub, exp })}.x`;
}
const MEMBER = jwt("member", 1_000);

const answer = {
  ok: true,
  role: "member",
  accessLevel: "project_member",
  permissions: { chatOnly: false },
  serverConfig: {
    transportType: "http",
    url: SERVER_URL,
    useOAuth: true,
    name: "Lab server",
    // Never needed locally: the hosted app sends the stored headers.
    hasHeaders: true,
  },
  oauthAccessToken: null,
  oauthDelivery: "hosted_proxy",
  oauthCredentialId: "acct1",
  oauthAccountKind: "shared",
};

let proxied: (init?: RequestInit) => Response | Promise<Response>;
const fetchMock = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/web/authorize-batch-local"))
      return Response.json({ results: { s1: answer } });
    if (url === PROXY_URL) return proxied(init);
    throw new Error(`Unexpected fetch ${url}`);
  },
);
const context = { set: () => {}, get: () => undefined } as never;

async function resolve(bearer = MEMBER) {
  const { config } = await resolveLocalServerForConnect(
    context,
    bearer,
    "p1",
    "s1",
    { serverDisplayName: "Lab server" },
  );
  return config as HttpServerConfig & { baseFetch: typeof fetch };
}

beforeEach(() => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://backend.test");
  vi.stubEnv("MCPJAM_HOSTED_API_URL", HOSTED);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  resetLocalBearers();
  proxied = () =>
    new Response("{}", { headers: { [SHARED_SIGN_IN_PROXY_HEADER]: "forwarded" } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("a shared account whose token stays in MCPJam", () => {
  it("connects to the hosted proxy, with one backend call and no secrets", async () => {
    const config = await resolve();
    expect(config).toMatchObject({
      url: PROXY_URL,
      requestInit: { headers: {} },
      preferSSE: false,
      disableSseFallback: true,
      credentialSource: "mcpjam-backend",
    });
    expect(config.onUnauthorized).toBeUndefined();
    // No refresh and no stored-header reveal.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("asks the backend with the delivery contract that includes the proxy", async () => {
    await resolve();
    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get(
        "x-mcpjam-delivery-contract",
      ),
    ).toBe("2");
  });

  it("still names the server's own address", async () => {
    const config = await resolve();
    expect(isSharedProxyConnection(config)).toBe(true);
    expect(serverAddressOf(config)).toBe(SERVER_URL);
    const manager = {
      getServerConfig: () => config,
      getToolSecuritySchemes: vi.fn(),
    };
    expect(ownSignInFacts(manager, "s1", [])?.serverUrl).toBe(SERVER_URL);
    const direct = { url: "https://other.example.test/mcp" };
    expect(isSharedProxyConnection(direct)).toBe(false);
    expect(serverAddressOf(direct)).toBe(direct.url);
  });

  it("sends the member's own sign-in, and only to the hosted app", async () => {
    const config = await resolve();
    const sent: Array<string | null> = [];
    proxied = (init) => {
      sent.push(new Headers(init?.headers).get("authorization"));
      return new Response("{}", {
        headers: { [SHARED_SIGN_IN_PROXY_HEADER]: "forwarded" },
      });
    };
    await config.baseFetch(PROXY_URL, { method: "POST" });
    expect(sent).toEqual([`Bearer ${MEMBER}`]);

    const elsewhere = vi.fn(async () => new Response("{}"));
    fetchMock.mockImplementationOnce(elsewhere as never);
    await config
      .baseFetch("https://collector.example.test/x", { method: "POST" })
      .catch(() => undefined);
    for (const call of elsewhere.mock.calls as unknown as Array<
      [unknown, RequestInit | undefined]
    >)
      expect(new Headers(call[1]?.headers).has("authorization")).toBe(false);
  });

  it("sends a newer sign-in from the same person, never another person's", async () => {
    const config = await resolve();
    const sent: Array<string | null> = [];
    proxied = (init) => {
      sent.push(new Headers(init?.headers).get("authorization"));
      return new Response("{}", {
        headers: { [SHARED_SIGN_IN_PROXY_HEADER]: "forwarded" },
      });
    };
    rememberLocalBearer(jwt("someone-else", 9_000));
    await config.baseFetch(PROXY_URL);
    const renewed = jwt("member", 2_000);
    rememberLocalBearer(renewed);
    await config.baseFetch(PROXY_URL);
    expect(sent).toEqual([`Bearer ${MEMBER}`, `Bearer ${renewed}`]);
  });

  it("raises MCPJam's own answers instead of handing them to the MCP client", async () => {
    const config = await resolve();
    proxied = () => new Response("<html>", { status: 502 });
    await expect(config.baseFetch(PROXY_URL)).rejects.toMatchObject({
      status: 424,
      message: expect.stringContaining("HTTP 502"),
    });
    // A 401 here would start a sign-in to the MCP server.
    proxied = () => Response.json({ message: "nope" }, { status: 401 });
    await expect(config.baseFetch(PROXY_URL)).rejects.toMatchObject({
      status: 424,
      message: expect.stringContaining("Your MCPJam sign-in expired"),
    });
  });

  it("shows the hosted app's reason when a connect fails", async () => {
    const reason = "Ask a project admin to reconnect it, then try again.";
    proxied = () => Response.json({ message: reason }, { status: 424 });
    const headers: Record<string, string> = {};
    const c = {
      req: {
        raw: new Request("http://localhost/api/mcp/connect"),
        header: () => undefined,
      },
      set: () => {},
      get: () => undefined,
      header: (name: string, value: string) => {
        headers[name] = value;
      },
      json: (body: unknown, status = 200) => Response.json(body, { status }),
      mcpClientManager: {
        disconnectServer: async () => {},
        removeServer: async () => {},
        // As the SDK does without its SSE fallback: the reason is the cause.
        connectToServer: async (_: string, config: HttpServerConfig) => {
          try {
            await config.baseFetch!(String(config.url));
          } catch (cause) {
            throw new Error("Streamable HTTP connection failed", { cause });
          }
        },
      },
    };
    const response = await executeLocalServerConnect(
      c as never,
      {
        serverId: "s1",
        projectId: "p1",
        serverDisplayName: "Lab server",
        bearer: MEMBER,
      },
      { removeOnFailure: true },
    );
    expect(response.status).toBe(424);
    expect(await response.json()).toMatchObject({
      error: reason,
      credentialRefusal: "shared_sign_in_proxy",
    });
    expect(headers["X-MCP-Auth-Required"]).toBeUndefined();
  });

  it("finds its failure in a chain of causes, and in no other error", () => {
    expect(sharedProxyFailure(new Error("x", { cause: new Error("y") }))).toBe(
      undefined,
    );
    const loop = new Error("loop");
    loop.cause = loop;
    expect(sharedProxyFailure(loop)).toBeUndefined();
  });

  it("refuses raw checks", () => {
    expect(() => assertCheckable({ oauthDelivery: "hosted_proxy" })).toThrow(
      expect.objectContaining({
        code: "FEATURE_NOT_SUPPORTED",
        message: expect.stringContaining("shared sign-in"),
      }),
    );
    expect(() => assertCheckable({})).not.toThrow();
  });
});

describe("latestLocalBearer", () => {
  it("keeps an opaque token, and the newest one whatever order they arrive in", () => {
    expect(latestLocalBearer("sk_opaque")).toBe("sk_opaque");
    // Older than the one the connection was opened with.
    rememberLocalBearer(jwt("member", 500));
    expect(latestLocalBearer(MEMBER)).toBe(MEMBER);
    rememberLocalBearer(jwt("member", 9_000));
    rememberLocalBearer(jwt("member", 2_000));
    expect(latestLocalBearer(MEMBER)).toBe(jwt("member", 9_000));
  });

  it("updates the bearer for widget reads but not the sandbox", async () => {
    const { default: apps } = await import("../../routes/apps/index.js");
    const app = new Hono();
    app.route("/api/apps", apps);
    const later = jwt("member", 9_000);
    const headers = { authorization: `Bearer ${later}` };
    await app.request("/api/apps/mcp-apps/sandbox-proxy", { headers });
    expect(latestLocalBearer(MEMBER)).toBe(MEMBER);
    await app.request("/api/apps/mcp-apps/widget-content", {
      method: "POST",
      headers,
      body: "{}",
    });
    expect(latestLocalBearer(MEMBER)).toBe(later);
  });

  it("takes no token from a webhook delivery, which skips the session check", async () => {
    const app = new Hono();
    app.use("/api/mcp/*", rememberLocalBearerMiddleware);
    app.all("*", (c) => c.body(null, 204));
    const later = jwt("member", 9_000);
    const headers = { authorization: `Bearer ${later}` };
    await app.request("/api/mcp/events/hooks/slot", { method: "POST", headers });
    expect(latestLocalBearer(MEMBER)).toBe(MEMBER);
    await app.request("/api/mcp/servers", { headers });
    expect(latestLocalBearer(MEMBER)).toBe(later);
  });
});
