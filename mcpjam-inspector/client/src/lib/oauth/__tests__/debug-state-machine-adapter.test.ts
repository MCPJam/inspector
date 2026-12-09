import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_OAUTH_FLOW_STATE,
  type OAuthFlowState,
} from "@mcpjam/sdk/browser";
import {
  createDebugRequestExecutor,
  createInspectorOAuthStateMachine,
  type InspectorOAuthStateMachineConfig,
} from "../debug-state-machine-adapter";
import { authFetch } from "@/lib/session-token";
import { WebApiError } from "@/lib/apis/web/base";

const createOAuthStateMachineSpy = vi.fn(() => ({
  proceedToNextStep: vi.fn(),
  startGuidedFlow: vi.fn(),
  resetFlow: vi.fn(),
}));

vi.mock("@mcpjam/sdk/browser", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mcpjam/sdk/browser")>();
  return {
    ...actual,
    createOAuthStateMachine: (config: unknown) =>
      createOAuthStateMachineSpy(config as never),
  };
});

const tryResolveProjectServer = vi.fn();
vi.mock("@/lib/apis/web/context", () => ({
  tryResolveProjectServer: (name: string) => tryResolveProjectServer(name),
}));

const fetchOAuthClientSecret = vi.fn();
vi.mock("@/lib/apis/hosted-oauth-client-secret-api", () => ({
  fetchOAuthClientSecret: (req: unknown) => fetchOAuthClientSecret(req),
}));

vi.mock("@/lib/config", () => ({ HOSTED_MODE: false }));
vi.mock("@/lib/session-token", () => ({ authFetch: vi.fn() }));

const SERVER_NAME = "Test Server";

type LoaderInput = { serverName: string; serverUrl: string };
type CapturedConfig = {
  hasClientSecret?: boolean;
  loadPreregisteredCredentials: (
    input: LoaderInput,
  ) => Promise<{ clientId?: string; clientSecret?: string }>;
};

function buildMachineConfig(
  overrides: Partial<InspectorOAuthStateMachineConfig>,
): CapturedConfig {
  createOAuthStateMachineSpy.mockClear();
  const state: OAuthFlowState = { ...EMPTY_OAUTH_FLOW_STATE };
  createInspectorOAuthStateMachine({
    protocolVersion: "2025-11-25",
    registrationStrategy: "preregistered",
    state,
    getState: () => state,
    updateState: vi.fn(),
    serverUrl: "https://mcp.example.com",
    serverName: SERVER_NAME,
    ...overrides,
  });
  return createOAuthStateMachineSpy.mock.calls[0][0] as CapturedConfig;
}

const loaderInput: LoaderInput = {
  serverName: SERVER_NAME,
  serverUrl: "https://mcp.example.com",
};

describe("Inspector OAuth adapter pre-registered client secret", () => {
  beforeEach(() => {
    localStorage.clear();
    tryResolveProjectServer.mockReset();
    fetchOAuthClientSecret.mockReset();
    localStorage.setItem(
      `mcp-client-${SERVER_NAME}`,
      JSON.stringify({ client_id: "client_abc" }),
    );
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("fetches the Convex-backed secret and marks the client confidential", async () => {
    tryResolveProjectServer.mockReturnValue({
      projectId: "proj_1",
      serverId: "srv_1",
    });
    fetchOAuthClientSecret.mockResolvedValue({ clientSecret: "shhh" });

    const config = buildMachineConfig({ hasClientSecret: true });

    expect(config.hasClientSecret).toBe(true);
    const creds = await config.loadPreregisteredCredentials(loaderInput);
    expect(creds).toEqual({ clientId: "client_abc", clientSecret: "shhh" });
    expect(fetchOAuthClientSecret).toHaveBeenCalledWith({
      projectId: "proj_1",
      serverId: "srv_1",
    });
  });

  it("uses an explicit profile secret without fetching from Convex", async () => {
    const config = buildMachineConfig({
      preregisteredClientId: "client_from_profile",
      preregisteredClientSecret: "  explicit-secret  ",
    });

    expect(config.hasClientSecret).toBe(true);
    const creds = await config.loadPreregisteredCredentials(loaderInput);
    expect(creds.clientId).toBe("client_from_profile");
    // The exact typed secret is used in the live token exchange, including
    // any leading/trailing whitespace — trimming it would silently
    // authenticate with a different secret than the one the user entered.
    expect(creds.clientSecret).toBe("  explicit-secret  ");
    expect(fetchOAuthClientSecret).not.toHaveBeenCalled();
    expect(tryResolveProjectServer).not.toHaveBeenCalled();
  });

  it("treats a whitespace-only profile secret as absent and falls back to Convex", async () => {
    tryResolveProjectServer.mockReturnValue({
      projectId: "proj_1",
      serverId: "srv_1",
    });
    fetchOAuthClientSecret.mockResolvedValue({ clientSecret: "shhh" });

    const config = buildMachineConfig({
      preregisteredClientId: "client_from_profile",
      preregisteredClientSecret: "   ",
      hasClientSecret: true,
    });

    const creds = await config.loadPreregisteredCredentials(loaderInput);
    expect(creds.clientSecret).toBe("shhh");
    expect(fetchOAuthClientSecret).toHaveBeenCalled();
  });

  it("pairs a profile clientId with the Convex-backed secret", async () => {
    tryResolveProjectServer.mockReturnValue({
      projectId: "proj_1",
      serverId: "srv_1",
    });
    fetchOAuthClientSecret.mockResolvedValue({ clientSecret: "shhh" });

    const config = buildMachineConfig({
      preregisteredClientId: "client_from_profile",
      hasClientSecret: true,
    });

    const creds = await config.loadPreregisteredCredentials(loaderInput);
    // The profile clientId is authoritative over the stored record, and the
    // synced secret still applies — it belongs to the server, not the record.
    expect(creds).toEqual({
      clientId: "client_from_profile",
      clientSecret: "shhh",
    });
  });

  it("stops when the saved server has no Convex mapping", async () => {
    tryResolveProjectServer.mockReturnValue(null);

    const config = buildMachineConfig({ hasClientSecret: true });
    await expect(config.loadPreregisteredCredentials(loaderInput)).rejects.toThrow(
      "Could not find the saved OAuth settings",
    );
    expect(fetchOAuthClientSecret).not.toHaveBeenCalled();
  });

  it("explains a secret refusal and allows a later retry", async () => {
    tryResolveProjectServer.mockReturnValue({
      projectId: "proj_1",
      serverId: "srv_1",
    });
    fetchOAuthClientSecret
      .mockRejectedValueOnce(
        new WebApiError(403, "not_server_creator", "Permission denied"),
      )
      .mockResolvedValueOnce({ clientSecret: "test-credential" });

    const config = buildMachineConfig({ hasClientSecret: true });
    await expect(config.loadPreregisteredCredentials(loaderInput)).rejects.toThrow(
      "Enter test client credentials to continue.",
    );
    expect(await config.loadPreregisteredCredentials(loaderInput)).toMatchObject({
      clientSecret: "test-credential",
    });
  });

  it("memoizes a successful fetch across loader invocations", async () => {
    tryResolveProjectServer.mockReturnValue({
      projectId: "proj_1",
      serverId: "srv_1",
    });
    fetchOAuthClientSecret.mockResolvedValue({ clientSecret: "shhh" });

    const config = buildMachineConfig({ hasClientSecret: true });
    await config.loadPreregisteredCredentials(loaderInput);
    await config.loadPreregisteredCredentials(loaderInput);

    expect(fetchOAuthClientSecret).toHaveBeenCalledTimes(1);
  });

  it("does not mark the client confidential when no secret is configured", async () => {
    const config = buildMachineConfig({});

    expect(config.hasClientSecret).toBe(false);
    const creds = await config.loadPreregisteredCredentials(loaderInput);
    expect(creds.clientSecret).toBeUndefined();
    expect(fetchOAuthClientSecret).not.toHaveBeenCalled();
  });

  it("scrubs any legacy client_secret persisted in localStorage", async () => {
    localStorage.setItem(
      `mcp-client-${SERVER_NAME}`,
      JSON.stringify({ client_id: "client_abc", client_secret: "leaked" }),
    );

    const config = buildMachineConfig({ hasClientSecret: false });
    await config.loadPreregisteredCredentials(loaderInput);

    const stored = JSON.parse(
      localStorage.getItem(`mcp-client-${SERVER_NAME}`) ?? "{}",
    );
    expect(stored).not.toHaveProperty("client_secret");
    expect(stored.client_id).toBe("client_abc");
  });
});

describe("Inspector OAuth adapter one-step stepping", () => {
  it("omits scheduleAutoAdvance so each Continue advances exactly one step", () => {
    const config = buildMachineConfig({}) as unknown as Record<string, unknown>;
    // Absent, not merely undefined: the SDK debug machines call
    // scheduleAutoAdvance via optional chaining, so leaving it out is precisely
    // what stops the prepare -> send -> receive burst on a single click.
    expect("scheduleAutoAdvance" in config).toBe(false);
  });
});

describe("Inspector OAuth debug proxy failures", () => {
  const authFetchMock = vi.mocked(authFetch);
  const request = {
    method: "GET",
    url: "https://mcp.example.com/mcp",
    headers: {},
  };

  function proxyFailure(body: string) {
    return new Response(body, { status: 400, statusText: "Bad Request" });
  }

  beforeEach(() => {
    authFetchMock.mockReset();
  });

  // Without the body the flow log and Sentry only ever saw "400 Bad Request",
  // which is the same string for an unresolvable host, a blocked private
  // address, and a timeout (INSPECTOR-CLIENT-21M).
  it("includes the proxy's reason for the failure", async () => {
    authFetchMock.mockResolvedValue(
      proxyFailure(
        JSON.stringify({
          error: "mcp.internal resolves to a private or reserved address",
        }),
      ),
    );

    await expect(createDebugRequestExecutor()(request)).rejects.toThrow(
      "Backend debug proxy error: 400 Bad Request: mcp.internal resolves to a private or reserved address",
    );
  });

  it("falls back to the raw body when it is plain text", async () => {
    authFetchMock.mockResolvedValue(
      proxyFailure("upstream connect error or disconnect/reset before headers"),
    );

    await expect(createDebugRequestExecutor()(request)).rejects.toThrow(
      "Backend debug proxy error: 400 Bad Request: upstream connect error or disconnect/reset before headers",
    );
  });

  // PLB-522: a hop in front of the route answered with an HTML page. The
  // route itself only ever answers JSON, so its markup is never the reason.
  describe("an HTML page in place of the proxy's answer", () => {
    const page = (head: string) =>
      `<!DOCTYPE html>\n\n<html lang="en">\n<head>\n    <base href="/login/">\n    <meta charset="utf-8">\n    ${head}\n</head>\n<body><form>Sign in</form></body>\n</html>`;
    const failWith = (body: string, status = 503, statusText = "") =>
      authFetchMock.mockResolvedValue(
        new Response(body, { status, statusText }),
      );
    const message = () =>
      createDebugRequestExecutor()(request).catch((e: Error) => e.message);
    const summary = (status: number, named = "") =>
      `Backend debug proxy error: ${status} : Couldn't reach MCPJam's server because a web page${named} answered instead`;
    const expectStart = (text: string, prefix: string) =>
      expect(text.slice(0, prefix.length)).toBe(prefix);

    // The INSPECTOR-CLIENT-2W5 head; its title is reconstructed (prod kept `<title>Web`).
    it("names a sign-in page by its title instead of quoting it", async () => {
      failWith(page("<title>Web Login</title>"));

      const text = await message();
      expectStart(text, summary(503, ' ("Web Login")'));
      expect(text).not.toContain("<");
    });

    // INSPECTOR-CLIENT-2T9: Cloudflare's own 524 page, comments before <html>.
    it("names a CDN error page the same way", async () => {
      failWith(
        `<!DOCTYPE html>\n<!--[if lt IE 7]> <html class="no-js ie6 oldie" lang="en-US"> <![endif]-->\n<!--[if gt IE 8]><!--> <html class="no-js" lang="en-US"> <!--<![endif]-->\n<head>\n<title>app.mcpjam.com | 524: A timeout occurred</title>\n</head><body>Cloudflare Ray ID: 8f1a2b3c4d5e6f70</body></html>`,
        524,
      );

      expectStart(
        await message(),
        summary(524, ' ("app.mcpjam.com | 524: A timeout occurred")'),
      );
    });

    // 2W5's page came from the user's network and 2T9's from MCPJam's own
    // edge, so the advice must not send the reader to check only their own.
    it("gives advice that fits a gateway page and MCPJam's own edge", async () => {
      failWith(page("<title>Web Login</title>"));

      const text = await message();
      expect(text).toContain(
        "Retry, or contact your network admin or MCPJam support if it keeps happening.",
      );
      expect(text).not.toContain("on your network");
    });

    it.each([
      ["no title", "<html>502 upstream</html>"],
      ["an empty title", page("<title>  \n </title>")],
      ["markup in the title", page("<title>Login <b>Portal</b></title>")],
    ])("leaves the title out when the page has %s", async (_label, body) => {
      failWith(body);

      expectStart(await message(), `${summary(503)}.`);
    });

    it("puts a long title on one line and cuts it at 80 characters", async () => {
      failWith(page(`<title>Sign in to\n      ${"x".repeat(100)}</title>`));

      expect(await message()).toContain(
        `("Sign in to ${"x".repeat(69)}") answered`,
      );
    });

    it("shows entities in the title as written", async () => {
      failWith(page("<title>AT&amp;T Login</title>"));

      expect(await message()).toContain('("AT&amp;T Login")');
    });

    it("keeps a JSON reason even when it quotes markup", async () => {
      failWith(JSON.stringify({ error: "<!DOCTYPE html> upstream page" }), 502);

      expect(await message()).toBe(
        "Backend debug proxy error: 502 : <!DOCTYPE html> upstream page",
      );
    });
  });

  // The cap applies to whichever branch produced the reason, not just the
  // raw-text fallback — a JSON `error` is just as capable of being huge.
  it.each([
    ["json", JSON.stringify({ error: "x".repeat(1000) })],
    ["raw text", "x".repeat(1000)],
  ])("caps a long %s reason", async (_label, body) => {
    authFetchMock.mockResolvedValue(proxyFailure(body));

    const error = await createDebugRequestExecutor()(request).catch((e) => e);
    expect(error.message).toBe(
      `Backend debug proxy error: 400 Bad Request: ${"x".repeat(300)}`,
    );
  });

  it("keeps the bare status line when the body is empty", async () => {
    authFetchMock.mockResolvedValue(proxyFailure(""));

    await expect(createDebugRequestExecutor()(request)).rejects.toThrow(
      "Backend debug proxy error: 400 Bad Request",
    );
  });

  // PLB-273: the proxy reached the server, and the server's certificate failed.
  // "Backend debug proxy error: 502" would blame MCPJam for it.
  it("shows a certificate failure as the server's, without the proxy prefix", async () => {
    const reason =
      "The server's TLS certificate could not be verified: unable to verify the first certificate; if the root CA is installed locally, try running Node.js with --use-system-ca";
    authFetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: reason }), {
        status: 502,
        statusText: "Bad Gateway",
      }),
    );

    const error = await createDebugRequestExecutor()(request).catch((e) => e);
    expect(error.message).toBe(reason);
  });

  // PLB-428: the proxy could not connect to the server at all.
  it("shows an unreachable server as the server's, without the proxy prefix", async () => {
    const reason =
      "The connection to the server failed: connect ECONNREFUSED ::1:3000; connect ECONNREFUSED 127.0.0.1:3000. Check that the server is running and reachable from this machine.";
    authFetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: reason }), {
        status: 502,
        statusText: "Bad Gateway",
      }),
    );

    const error = await createDebugRequestExecutor()(request).catch((e) => e);
    expect(error.message).toBe(reason);
  });
});

describe("Inspector OAuth adapter SSRF loopback opt-in", () => {
  // The SSRF guard blocks loopback metadata fetches unless the machine opts in.
  // The debugger is a local-dev surface, so it must opt in whenever the server
  // under test is itself loopback (e.g. a 127.0.0.1 dev MCP server) — otherwise
  // discovery is refused and the flow never reaches "Authorize" (regression the
  // oauth-debugger e2e caught).
  it("allows loopback metadata fetch for a 127.0.0.1 server under test", () => {
    const config = buildMachineConfig({
      serverUrl: "http://127.0.0.1:52144/mcp",
    }) as unknown as Record<string, unknown>;
    expect(config.allowLoopbackMetadataFetch).toBe(true);
  });

  it("does not allow loopback for a public server under test", () => {
    const config = buildMachineConfig({
      serverUrl: "https://mcp.example.com/mcp",
    }) as unknown as Record<string, unknown>;
    expect(config.allowLoopbackMetadataFetch).toBe(false);
  });

  // The loopback-literal test above cannot recognise the case that prompted
  // this: an authorization server on a custom hostname (`auth.local`) that
  // resolves to 127.0.0.1. Outside hosted mode the wider allowance covers it,
  // whatever the server URL happens to look like.
  it("allows private metadata fetches outside hosted mode", () => {
    const config = buildMachineConfig({
      serverUrl: "https://mcp.example.com/mcp",
    }) as unknown as Record<string, unknown>;
    expect(config.allowPrivateMetadataFetch).toBe(true);
  });
});
