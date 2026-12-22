/**
 * The worker entrypoint over the real wire: who `/mcp` serves, and what a
 * client is told when it is not served.
 *
 * The regression this file exists for: with no token, `initialize` and
 * `tools/list` answered 200, so a client never saw a 401 and never ran OAuth —
 * and then every tool call failed with "No bearer token on the request.",
 * because the worker could not mint the guest it had implicitly promised.
 *
 * Tokens are real RS256 JWTs. Their keys are served from a stubbed global
 * `fetch`, which is what jose's remote JWKS calls, so verification runs the
 * production key-resolution path rather than an injected key.
 */
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";
import { GUEST_ISSUER } from "../src/auth.js";
import {
  PLATFORM_CATALOG_OPERATIONS,
  runPlatformOperation,
} from "../src/tools/platformTools.js";
import type { PlatformToolContext } from "../src/server.js";
import { ALL_OPERATIONS, isOperationAvailable, operationFeature } from "@mcpjam/sdk/platform";
import { SKILLS_BUNDLE_CONTENTS } from "../src/generated/SkillsBundle.generated.js";
import { skillsForCaller } from "../src/tools/skillsSurface.js";
import { clearCallerFeaturesCache } from "@mcpjam/sdk/internal/mcp-surface";

const ORIGIN = "https://mcp.test";
const CLIENT_ID = "client_test_0123456789";
const AUTHKIT_DOMAIN = "login.example.test";
const AUTHKIT_ISSUER = `https://${AUTHKIT_DOMAIN}`;
const AUTHKIT_JWKS_URL = `${AUTHKIT_ISSUER}/oauth2/jwks`;
const GUEST_JWKS_URL = "https://app.example.test/api/web/guest-jwks";
const GUEST_MINT_URL = "https://app.example.test/api/web/guest-token";
const RESOURCE_METADATA_URL = `${ORIGIN}/.well-known/oauth-protected-resource/mcp`;

type GuestAccessSetting = "off" | "mixed" | undefined;

function makeEnv(
  options: { guestAccess?: GuestAccessSetting; serviceToken?: boolean } = {}
): Env {
  return {
    AUTHKIT_DOMAIN,
    WORKOS_CLIENT_ID: CLIENT_ID,
    PLATFORM_API_URL: "https://app.example.test/api/v1",
    MCPJAM_APP_ORIGIN: "https://app.example.test",
    MCPJAM_GUEST_JWKS_URL: GUEST_JWKS_URL,
    MCPJAM_GUEST_MINT_URL: GUEST_MINT_URL,
    ...(options.guestAccess
      ? { MCPJAM_GUEST_ACCESS: options.guestAccess }
      : {}),
    ...(options.serviceToken
      ? { MCPJAM_INSPECTOR_SERVICE_TOKEN: "service-token" }
      : {}),
  } as unknown as Env;
}

let authkitKey: CryptoKey;
let guestKey: CryptoKey;
let authkitJwks: { keys: unknown[] };
let guestJwks: { keys: unknown[] };

beforeAll(async () => {
  // One key pair per issuer for the whole file: jose caches a remote JWKS per
  // URL, so rotating keys between tests would test that cache instead.
  const authkit = await generateKeyPair("RS256", { extractable: true });
  const guest = await generateKeyPair("RS256", { extractable: true });
  authkitKey = authkit.privateKey;
  guestKey = guest.privateKey;
  authkitJwks = {
    keys: [
      { ...(await exportJWK(authkit.publicKey)), kid: "authkit", alg: "RS256" },
    ],
  };
  guestJwks = {
    keys: [
      { ...(await exportJWK(guest.publicKey)), kid: "guest", alg: "RS256" },
    ],
  };
});

/** Every outbound fetch the worker makes, by URL. */
let fetched: string[] = [];

function stubOutboundFetch(extra: Record<string, unknown> = {}) {
  fetched = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (target: unknown) => {
      const url = target instanceof Request ? target.url : String(target);
      fetched.push(url);
      if (url === AUTHKIT_JWKS_URL) return Response.json(authkitJwks);
      if (url === GUEST_JWKS_URL) return Response.json(guestJwks);
      if (url in extra) return Response.json(extra[url]);
      throw new Error(`Unexpected fetch: ${url}`);
    })
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearCallerFeaturesCache();
});

async function authkitToken(audience: string | string[] = `${ORIGIN}/mcp`, subject = "user_123"): Promise<string> {
  // Audienced to this server's resource identifier — what AuthKit mints for a
  // third-party MCP client such as Claude Code.
  return new SignJWT({})
    .setProtectedHeader({ alg: "RS256", kid: "authkit" })
    .setIssuer(AUTHKIT_ISSUER)
    .setAudience(audience)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(authkitKey);
}

async function guestToken(): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: "RS256", kid: "guest" })
    .setIssuer(GUEST_ISSUER)
    .setSubject("guest_123")
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(guestKey);
}

const INITIALIZE_PARAMS = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "test", version: "0" },
};

function mcpRequest(
  method: string,
  params: Record<string, unknown> = {},
  bearer?: string
): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (bearer !== undefined) headers.authorization = `Bearer ${bearer}`;
  return new Request(`${ORIGIN}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

/** Legacy-era responses are SSE (`event: message\ndata: {…}`); unwrap them. */
async function jsonRpcResponse(response: Response) {
  const text = await response.text();
  const json = text.startsWith("event:")
    ? JSON.parse(text.slice(text.indexOf("data: ") + 6).split("\n")[0]!)
    : JSON.parse(text);
  return json;
}

async function jsonRpcResult(response: Response): Promise<any> {
  return (await jsonRpcResponse(response)).result;
}

function expectOAuthChallenge(response: Response, error?: "invalid_token") {
  expect(response.status).toBe(401);
  const challenge = response.headers.get("www-authenticate") ?? "";
  expect(challenge).toMatch(/^Bearer /);
  expect(challenge).toContain(`resource_metadata="${RESOURCE_METADATA_URL}"`);
  if (error) {
    expect(challenge).toContain(`error="${error}"`);
  } else {
    // RFC 6750 §3.1: no error code when credentials are simply absent.
    expect(challenge).not.toContain("error=");
  }
  // A browser client can only read the challenge if it is exposed.
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  expect(response.headers.get("access-control-expose-headers")).toContain(
    "WWW-Authenticate"
  );
}

describe("dedicated Reports connection", () => {
  const origin = "https://reports-staging.mcpjam.com" as const;
  const env = { ...makeEnv({ guestAccess: "mixed", serviceToken: true }), REPORTS_ORIGIN: origin } satisfies Env;
  async function send(method: string, params: Record<string, unknown> = {}, token?: string) {
    const req = mcpRequest(method, params, token);
    return worker.fetch(new Request(origin + "/mcp", {
      method: "POST", headers: req.headers, body: await req.text(),
    }), env);
  }
  it("advertises its own resource and never serves a guest or general bearer", async () => {
    stubOutboundFetch();
    const metadata = await worker.fetch(new Request(origin + "/.well-known/oauth-protected-resource/mcp"), env);
    expect((await metadata.json()).resource).toBe(origin + "/mcp");
    for (const bearer of [undefined, await guestToken(), await authkitToken(), await authkitToken(CLIENT_ID), await authkitToken([origin + "/mcp", CLIENT_ID]), await authkitToken(origin + "/mcp","agent_reg_fixture")]) {
      const denied = await send("tools/list", {}, bearer);
      expect(denied.status).toBe(401);
      expect(denied.headers.get("www-authenticate")).toContain(origin + "/.well-known/oauth-protected-resource/mcp");
    }
  });
  it("serves the same catalog and project-authorized read to a Reports bearer", async () => {
    stubOutboundFetch({ "https://app.example.test/api/v1/projects": { items: [{ id: "p", name: "Research" }] } });
    const bearer = await authkitToken(origin + "/mcp");
    const listed = await jsonRpcResult(await send("tools/list", {}, bearer));
    expect(listed.tools.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining(["open_report","load_report","get_report_summary"]));
    expect(listed.tools.map((t: { name: string }) => t.name)).not.toContain("create_mock_server");
    const opened = await jsonRpcResult(await send("tools/call", { name: "open_report", arguments: {} }, bearer));
    expect(opened.structuredContent.projects).toEqual([{ id: "p", name: "Research" }]);
  });
  it("keeps the portal challenge and general server separate", async () => {
    const path = "/.well-known/openai-apps-challenge";
    const config = { ...env, OPENAI_APPS_CHALLENGE: "general", REPORTS_OPENAI_APPS_CHALLENGE: "reports" };
    expect(await (await worker.fetch(new Request(origin + path), config)).text()).toBe("reports");
    expect(await (await worker.fetch(new Request(ORIGIN + path), config)).text()).toBe("general");
    expect((await worker.fetch(new Request(origin + path), makeEnv())).status).toBe(404);
    expect((await worker.fetch(new Request(origin + path), { ...env, OPENAI_APPS_CHALLENGE: "only-general" })).status).toBe(404);
  });
});

describe("/mcp when signed-in only", () => {
  for (const guestAccess of ["off", undefined] as const) {
    const label = guestAccess ?? "unset";

    it(`answers a tokenless initialize and tools/list with the OAuth 401 (${label})`, async () => {
      stubOutboundFetch();
      const env = makeEnv({ guestAccess, serviceToken: true });

      for (const request of [
        mcpRequest("initialize", INITIALIZE_PARAMS),
        mcpRequest("tools/list"),
      ]) {
        expectOAuthChallenge(await worker.fetch(request, env));
      }
      // Refused before anything else happens: no guest is minted.
      expect(fetched).toEqual([]);
    });

    it(`rejects a guest token (${label})`, async () => {
      stubOutboundFetch();
      const response = await worker.fetch(
        mcpRequest("tools/list", {}, await guestToken()),
        makeEnv({ guestAccess, serviceToken: true })
      );
      expectOAuthChallenge(response, "invalid_token");
      // The guest issuer is not on the allow-list, so its JWKS is never read.
      expect(fetched).not.toContain(GUEST_JWKS_URL);
    });
  }

  it("treats an unrecognised value as off", async () => {
    stubOutboundFetch();
    const response = await worker.fetch(
      mcpRequest("initialize", INITIALIZE_PARAMS),
      makeEnv({ guestAccess: "on" as GuestAccessSetting, serviceToken: true })
    );
    expectOAuthChallenge(response);
  });

  it("rejects a malformed bearer", async () => {
    stubOutboundFetch();
    const response = await worker.fetch(
      mcpRequest("initialize", INITIALIZE_PARAMS, "not-a-jwt"),
      makeEnv({ guestAccess: "off" })
    );
    expectOAuthChallenge(response, "invalid_token");
  });

  it("serves a valid AuthKit token", async () => {
    stubOutboundFetch();
    const env = makeEnv({ guestAccess: "off" });
    const token = await authkitToken();

    const initialize = await worker.fetch(
      mcpRequest("initialize", INITIALIZE_PARAMS, token),
      env
    );
    expect(initialize.status).toBe(200);
    expect((await jsonRpcResult(initialize)).serverInfo.name).toBe(
      "MCPJam MCP"
    );

    const list = await worker.fetch(mcpRequest("tools/list", {}, token), env);
    expect(list.status).toBe(200);
    const names = (await jsonRpcResult(list)).tools.map(
      (tool: { name: string }) => tool.name
    );
    expect(names).toContain("get_me");
    expect(names).toContain("show_servers");
  });
});

describe("/mcp with guests (mixed)", () => {
  it("serves a tokenless request when the worker can mint, without minting at list time", async () => {
    stubOutboundFetch();
    const env = makeEnv({ guestAccess: "mixed", serviceToken: true });

    const initialize = await worker.fetch(
      mcpRequest("initialize", INITIALIZE_PARAMS),
      env
    );
    expect(initialize.status).toBe(200);
    const list = await worker.fetch(mcpRequest("tools/list"), env);
    expect(list.status).toBe(200);
    expect((await jsonRpcResult(list)).tools.length).toBeGreaterThan(0);
    // The guest is minted on first tool execution, never to list tools.
    expect(fetched).not.toContain(GUEST_MINT_URL);
  });

  it("omits feedback offers for both anonymous and signed guest sessions", async () => {
    stubOutboundFetch();
    const env = makeEnv({ guestAccess: "mixed", serviceToken: true });
    for (const token of [undefined, await guestToken()]) {
      const result = await jsonRpcResult(
        await worker.fetch(mcpRequest("initialize", INITIALIZE_PARAMS, token), env)
      );
      expect(result.instructions).toContain("permalinks");
      expect(result.instructions).not.toContain("feedback");
    }
  });

  it("serves a valid guest token", async () => {
    stubOutboundFetch();
    const response = await worker.fetch(
      mcpRequest("tools/list", {}, await guestToken()),
      makeEnv({ guestAccess: "mixed", serviceToken: true })
    );
    expect(response.status).toBe(200);
  });

  it("still serves a valid AuthKit token", async () => {
    stubOutboundFetch();
    const response = await worker.fetch(
      mcpRequest("tools/list", {}, await authkitToken()),
      makeEnv({ guestAccess: "mixed", serviceToken: true })
    );
    expect(response.status).toBe(200);
  });

  it("never downgrades a bad bearer to an anonymous guest", async () => {
    stubOutboundFetch();
    const response = await worker.fetch(
      mcpRequest("tools/list", {}, "not-a-jwt"),
      makeEnv({ guestAccess: "mixed", serviceToken: true })
    );
    expectOAuthChallenge(response, "invalid_token");
  });

  describe("without the mint secret", () => {
    let freshWorker: typeof worker;
    beforeAll(async () => {
      // Reset the isolate warning once. Loading the full SDK/tool registry is
      // setup work and can exceed a test's 5s budget in the parallel CI lane.
      vi.resetModules();
      freshWorker = (await import("../src/index.js")).default;
    }, 30_000);

    it("answers a tokenless request with the OAuth 401 and logs the misconfiguration once", async () => {
      stubOutboundFetch();
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const env = makeEnv({ guestAccess: "mixed" });

      for (const request of [
        mcpRequest("initialize", INITIALIZE_PARAMS),
        mcpRequest("tools/list"),
      ]) {
        expectOAuthChallenge(await freshWorker.fetch(request, env));
      }
      expect(errors).toHaveBeenCalledTimes(1);
      expect(String(errors.mock.calls[0]?.[0])).toContain(
        "MCPJAM_INSPECTOR_SERVICE_TOKEN"
      );
    });

    it("still verifies a presented guest token", async () => {
      stubOutboundFetch();
      vi.spyOn(console, "error").mockImplementation(() => {});
      const env = makeEnv({ guestAccess: "mixed" });

      const valid = await worker.fetch(
        mcpRequest("tools/list", {}, await guestToken()),
        env
      );
      expect(valid.status).toBe(200);

      const forged = await new SignJWT({})
        .setProtectedHeader({ alg: "RS256", kid: "guest" })
        .setIssuer(GUEST_ISSUER)
        .setSubject("guest_123")
        .setIssuedAt()
        .setExpirationTime("1h")
        .sign(authkitKey);
      const rejected = await worker.fetch(
        mcpRequest("tools/list", {}, forged),
        env
      );
      expectOAuthChallenge(rejected, "invalid_token");
    });
  });
});

describe("tools listed per caller", () => {
  const FEATURES_URL = "https://app.example.test/api/v1/me/features";
  const GATED_TOOLS = PLATFORM_CATALOG_OPERATIONS.map(({ name }) => name).filter(
    (name) => operationFeature(name) !== null
  );

  async function listedFor(token: string): Promise<string[]> {
    const response = await worker.fetch(
      mcpRequest("tools/list", {}, token),
      makeEnv({ guestAccess: "mixed" })
    );
    return (await jsonRpcResult(response)).tools.map(
      (tool: { name: string }) => tool.name
    );
  }

  it("requires both persona account gates in the selected organization on every call", async () => {
    const token = await authkitToken();
    const enabled = ["evals-preview", "eval-account-selection"];
    const target = { organizationId: "a", enabled: ["evals-preview"] };
    const projects = "https://app.example.test/api/v1/projects";
    const project = { id: "p", name: "Example", organizationId: "b" };
    const accounts = projects + "/p/eval-suites/s/environments/e/personas/person/accounts";
    stubOutboundFetch({
      [FEATURES_URL]: {
        enabled,
        organizations: [target, { organizationId: "b", enabled }],
      },
      [projects]: { items: [project] },
      [accounts]: { canEdit: false, servers: [] },
    });
    const read = "get_eval_persona_accounts";
    const write = "set_eval_persona_account";
    const send = async (call = false) => {
      const req = call
        ? mcpRequest("tools/call", {
            name: read,
            arguments: { project: "p", suiteId: "s", environmentId: "e", personaId: "person" },
          }, token)
        : mcpRequest("tools/list", {}, token);
      req.headers.set("McpJam-Organization-Id", "a");
      return worker.fetch(req, makeEnv({ guestAccess: "mixed" }));
    };
    const ambiguous = await listedFor(token);
    const disabled = await (await send()).text();
    target.enabled = enabled;
    const available = await (await send()).text();
    for (const name of [read, write]) {
      expect(ambiguous).not.toContain(name);
      expect(disabled).not.toContain(name);
      expect(available).toContain(name);
    }
    expect((await jsonRpcResult(await send(true))).isError).toBe(true);
    expect(fetched).not.toContain(accounts);
    project.organizationId = "a";
    expect(await (await send(true)).text()).toContain("canEdit");
    target.enabled = ["eval-account-selection"];
    expect(await (await send(true)).text()).toContain(`Tool ${read} not found`);
    expect(fetched.filter((url) => url === accounts)).toHaveLength(1);
  });

  it.each([
    { name: "get_eval_persona_accounts", args: {}, result: { canEdit: true, servers: [] } },
    { name: "set_eval_persona_account", args: { serverId: "srv", connectionId: "choice" }, result: { updated: true } },
  ])("resolves duplicate project names within the selected organization for $name", async ({ name, args, result }) => {
    const token = await authkitToken();
    const enabled = ["evals-preview", "eval-account-selection"];
    const projects = "https://app.example.test/api/v1/projects";
    const accounts = (id: string) => projects + "/" + id + "/eval-suites/s/environments/e/personas/person/accounts";
    const organizations = ["a", "b"].map((organizationId) => ({ organizationId, enabled }));
    stubOutboundFetch({
      [FEATURES_URL]: { enabled, organizations },
      [projects]: {
        items: organizations.map(({ organizationId }) => ({ id: "p" + organizationId, name: "Shared", organizationId })),
      },
      [accounts("pb")]: result,
    });
    const req = mcpRequest("tools/call", {
      name,
      arguments: { project: "Shared", suiteId: "s", environmentId: "e", personaId: "person", ...args },
    }, token);
    req.headers.set("McpJam-Organization-Id", "b");
    const response = await worker.fetch(req, makeEnv({ guestAccess: "mixed" }));
    expect((await jsonRpcResult(response)).isError).not.toBe(true);
    expect(fetched.filter((url) => url.endsWith("/accounts"))).toEqual([accounts("pb")]);
  });

  it.each([
    { name: "explore_eval_goals", path: "explore", args: { personaId: "person", input: { manualGoal: "Plan" } } },
    { name: "review_eval_goals", path: "review", args: {} },
    { name: "decide_eval_goal", path: "decide", args: { suggestionId: "manual", decision: { action: "reject" } } },
  ])("requires the selected organization for $name with duplicate projects", async ({ name, path, args }) => {
    const token = await authkitToken();
    const enabled = ["evals-preview"];
    const projects = "https://app.example.test/api/v1/projects";
    const endpoint = projects + "/pb/eval-goals/" + path;
    const organizations = ["a", "b"].map((organizationId) => ({ organizationId, enabled }));
    stubOutboundFetch({
      [FEATURES_URL]: { enabled, organizations },
      [projects]: {
        items: organizations.map(({ organizationId }) => ({ id: "p" + organizationId, name: "Shared", organizationId })),
      },
      [endpoint]: { requestId: "draft" },
    });
    const send = (project: string, org?: string) => {
      const req = mcpRequest("tools/call", {
        name,
        arguments: { project, requestId: "draft", ...args },
      }, token);
      if (org) req.headers.set("McpJam-Organization-Id", org);
      return worker.fetch(req, makeEnv({ guestAccess: "mixed" }));
    };
    expect(await (await send("Shared")).text()).toContain("Tool " + name + " not found");
    expect((await jsonRpcResult(await send("pa", "b"))).isError).toBe(true);
    expect(fetched.some((url) => url.includes("/eval-goals/"))).toBe(false);
    expect((await jsonRpcResult(await send("Shared", "b"))).isError).not.toBe(true);
    expect(fetched.filter((url) => url.includes("/eval-goals/"))).toEqual([endpoint]);
  });

  it("binds Coverage to a fresh membership on list and call", async () => {
    const token = await authkitToken();
    const enabled = ["evals-preview"];
    const organizations = [
      { organizationId: "a", enabled },
      { organizationId: "b", enabled: [] },
    ];
    const url = "https://app.example.test/api/v1/projects";
    const project = { id: "p", name: "Example", organizationId: "b" };
    const coverage = url + "/p/eval-coverage";
    stubOutboundFetch({
      [FEATURES_URL]: { enabled, organizations },
      [url]: { items: [project, { id: "other", name: "Example", organizationId: "b" }] },
      [coverage]: { items: [{ goalId: "saved" }] },
    });
    const send = async (org: string, selector?: string) => {
      const req = selector
        ? mcpRequest("tools/call", { name: "get_eval_coverage", arguments: { project: selector } }, token)
        : mcpRequest("tools/list", {}, token);
      req.headers.set("McpJam-Organization-Id", org);
      return worker.fetch(req, makeEnv({ guestAccess: "mixed" }));
    };
    expect(await listedFor(token)).not.toContain("get_eval_coverage");
    expect(await (await send("b")).text()).not.toContain("get_eval_coverage");
    expect(await (await send("a")).text()).toContain("get_eval_coverage");
    expect((await jsonRpcResult(await send("a", "p"))).isError).toBe(true);
    expect(fetched).not.toContain(coverage);
    project.organizationId = "a";
    expect(await (await send("a", "Example")).text()).toContain("saved");
    organizations[0]!.enabled = [];
    expect(await (await send("a", "Example")).text()).toContain("Tool get_eval_coverage not found");
    expect(fetched.filter((u) => u === coverage)).toHaveLength(1);
    expect(fetched.filter((u) => u === FEATURES_URL)).toHaveLength(6);
  });

  it("lists a beta only to a caller whose organization has it", async () => {
    stubOutboundFetch({
      [FEATURES_URL]: {
        enabled: ["mock-servers"],
        organizations: [{ organizationId: "org-a", enabled: ["mock-servers"] }],
      },
    });
    const names = await listedFor(await authkitToken());
    expect(names).toEqual(expect.arrayContaining(["create_mock_server", "close_mock_run"]));
    expect(names).not.toContain("list_directory_submissions");
    expect(fetched.filter((url) => url === FEATURES_URL)).toHaveLength(1);
  });

  it("lists released tools only when the report can't be read", async () => {
    // The stub throws for the report URL, as a deployment without it would fail.
    stubOutboundFetch();
    const names = await listedFor(await authkitToken());
    expect(names).toContain("list_projects");
    expect(names.filter((name) => GATED_TOOLS.includes(name))).toEqual([]);
  });

  it("lists a guest released tools without asking for a report", async () => {
    stubOutboundFetch();
    const names = await listedFor(await guestToken());
    expect(names.filter((name) => GATED_TOOLS.includes(name))).toEqual([]);
    expect(fetched).not.toContain(FEATURES_URL);
  });

  it.each([{}, { climbs: true }, { "session-review": true }])(
    "never teaches unavailable beta tools for %j",
    (features) => {
      for (const skill of skillsForCaller(features)) {
        for (const { uri } of skill.resources) {
          const named = GATED_TOOLS.filter((name) =>
            new RegExp(`\\b${name}\\b`).test(SKILLS_BUNDLE_CONTENTS[uri]!)
          );
          expect(named.filter((name) => !isOperationAvailable(name, features)), uri).toEqual([]);
        }
      }
    }
  );

  it.each([
    ["evals-preview session-review", "resume-benchmark-review", "get_review_status", true],
    ["evals-preview session-review", "resume-benchmark-review", "get_review_status", false],
    ["evals-preview climbs eval-experiment-launch mock-servers", "run-a-versioned-experiment", "start_experiment", true],
    ["evals-preview climbs eval-experiment-launch mock-servers", "run-a-versioned-experiment", "start_experiment", false],
    ["evals-preview", "run-a-benchmark", "plan_eval_benchmark", true],
    ["evals-preview", "run-a-benchmark", "plan_eval_benchmark", false],
    ["evals-preview", "run-a-benchmark", "request_benchmark_approval", true],
    ["evals-preview", "run-a-benchmark", "request_benchmark_approval", false],
    ["evals-preview", "run-a-benchmark", "get_benchmark_approval", true],
    ["evals-preview", "run-a-benchmark", "get_benchmark_approval", false],
    ["session-review", "review-an-mcp-run", "get_review_queue", true],
    ["session-review", "review-an-mcp-run", "get_review_queue", false],
    ["climbs", "climb-an-mcp-server", "get_climb", true],
    ["climbs", "climb-an-mcp-server", "get_climb", false],
  ] as const)("matches %s guide %s to %s (enabled: %s)", async (feature, guide, tool, enabled) => {
    const keys = feature.split(" ");
    if (!enabled) keys.pop();
    const uri = `skill://mcpjam/${guide}/SKILL.md`;
    const env = makeEnv({ guestAccess: "mixed" });
    stubOutboundFetch({
      [FEATURES_URL]: {
        enabled: keys,
        organizations: [{ organizationId: "org-a", enabled: keys }],
      },
    });
    const member = await authkitToken();
    const guest = await guestToken();
    for (const token of [member, guest]) {
      const call = async (method: string, params = {}) =>
        jsonRpcResponse(await worker.fetch(mcpRequest(method, params, token), env));
      const tools = await listedFor(token);
      const { result: catalog } = await call("skills/list");
      const { result: resources } = await call("resources/list");
      const visible = enabled && token === member;
      expect(tools.includes(tool)).toBe(visible);
      expect(catalog.cacheScope).toBe("private");
      expect(catalog.skills.some((s: { uri: string }) => s.uri === uri)).toBe(visible);
      expect(resources.resources.some((r: { uri: string }) => r.uri === uri)).toBe(visible);
      const manifest = await call("skills/get", { uri });
      const file = await call("resources/read", { uri });
      if (visible) {
        expect(manifest.result.skill.uri).toBe(uri);
        expect(manifest.result.cacheScope).toBe("private");
        const guideText = file.result.contents[0].text;
        expect(guideText).toContain(tool);
        if (guide === "climb-an-mcp-server") {
          expect(guideText).toContain("Keeping a change selects it for review.");
        }
        if (guide === "resume-benchmark-review") {
          expect(guideText).toContain("current support, not verification history");
          expect(guideText).toContain("bounded history");
          expect(guideText).toContain("Suggested from this finding");
          expect(guideText).toContain("Only the member can choose **Save to Benchmark**");
          expect(guideText).toMatch(
            /original `runId` and exact `decidedAt`.*Set only `outcomeRunId`/s,
          );
          expect(guideText).toContain("advisory.iterations");
          expect(guideText).toContain("mark the evidence incomplete");
          expect(guideText).toContain("Only a member can verify a fix");
        }
        if (guide === "run-a-versioned-experiment") {
          expect(guideText).toContain("even for registered Preview builds");
          expect(guideText).toMatch(
            /start_experiment.*plan_eval_benchmark.*approvedPreview.*request_benchmark_approval.*get_benchmark_approval.*submit_experiment_round.*kind: "baseline".*kind: "change"/s,
          );
          expect(guideText).toContain("Never pass a pair to `run_eval_benchmark`");
          expect(guideText).toContain("original allowance");
          expect(guideText).toContain("settled `controlRunId`");
          const mock = guideText.split("## Compare linked mock versions")[1];
          expect(mock).toContain("same mock `serverId`");
          expect(mock).toContain("original allowance without `limitMicros`");
          expect(mock).toMatch(
            /unchanged selection.*planHash.*inputHash.*only to `request_benchmark_approval`.*approvedMock.*same requester.*get_benchmark_approval.*top-level `approvedMock`.*submit_experiment_round.*kind: "baseline".*measured control.*kind: "change".*controlRunId/s,
          );
        }
        if (guide === "run-a-benchmark") {
          expect(guideText).toContain("only on the original request");
          expect(guideText).toContain("requestKey: originalRequestId");
          expect(guideText).toContain("requestKey: verificationRequestId");
          expect(guideText).toContain("Never replace an existing key");
          expect(guideText).toContain("project alone cannot list pending requests");
          expect(guideText).toContain('status: "running"');
          expect(guideText).toContain('nextAction: "wait"');
          expect(guideText).toContain("Do not re-plan or launch");
          expect(guideText).toContain("revoked");
          expect(guideText).toContain("original plan hash");
          expect(guideText).toContain("new verification request ID");
          expect(guideText).toContain("new approved plan and input hashes");
          expect(guideText).toContain("verificationOf: originalRequestId");
          expect(guideText).toContain("same approved spending limit");
        }
      } else {
        expect(manifest.error.code).toBe(-32602);
        expect(file.error.code).toBe(-32602);
      }
    }
  });
});

describe("directory readiness over MCP alone", () => {
  it("lists the readiness-run tools, and does not run an unlisted submission tool", async () => {
    // An agent with only connected tools: no CLI, no app, one JSON-RPC
    // endpoint. A readiness run is outside the beta unless it grades a
    // submission, so these are listed for every caller.
    stubOutboundFetch();
    const env = makeEnv({ guestAccess: "off" });
    const token = await authkitToken();
    const listed = await jsonRpcResult(
      await worker.fetch(mcpRequest("tools/list", {}, token), env)
    );
    const names: string[] = listed.tools.map(
      (tool: { name: string }) => tool.name
    );
    expect(names).toEqual(
      expect.arrayContaining([
        "start_claude_readiness_run",
        "start_openai_readiness_run",
        "start_muse_readiness_run",
        "get_readiness_run",
        "list_readiness_runs",
        "cancel_readiness_run",
        "resume_readiness_run",
        "get_readiness_report",
      ])
    );

    const called = await worker.fetch(
      mcpRequest(
        "tools/call",
        {
          name: "get_directory_flow",
          arguments: { flow: "claude-connector", step: "listing" },
        },
        token
      ),
      env
    );
    expect(await called.text()).toContain("Tool get_directory_flow not found");
    // Only the features report: the unlisted tool never reached the API.
    expect(
      fetched.filter(
        (url) => url.includes("/api/v1/") && !url.endsWith("/me/features")
      )
    ).toEqual([]);
  });

  it("resumes a submission from its id: the handoff, the findings it points at, then the pack", async () => {
    // A second agent given only the link's project and submission, with no
    // history: what to do next comes from the record, as data it can call.
    // Runs the tools directly, as the worker does for a caller whose
    // organization has directory readiness.
    const api = "https://app.example.test/api/v1";
    const submission = `${api}/projects/project-1/directory-submissions/sub-1`;
    const scope = { project: "project-1", submission: "sub-1" };
    const pageFindings = {
      operation: "list_directory_submission_findings",
      why: "12 checks fail the run, and this summary lists the first 10. Page through the violated findings for the rest.",
      input: { ...scope, status: "violated" },
    };
    const pack = {
      format: "markdown",
      filename: "claude-connector-sub-1-r4.md",
      mediaType: "text/markdown",
      content: "# Claude connector: sub-1\n",
    };
    stubOutboundFetch({
      [`${api}/projects`]: {
        items: [{ id: "project-1", name: "Acme", organizationId: "org-a", updatedAt: 1 }],
      },
      [`${submission}/handoff`]: {
        submission: { id: "sub-1", projectId: "project-1", revision: 4 },
        currentStep: "connection",
        nextActions: [pageFindings],
      },
      [`${submission}/findings?status=violated`]: {
        items: [{ checkId: "claude.endpoint.https", status: "violated", step: "connection" }],
      },
      [`${submission}/export?format=markdown`]: pack,
    });
    const context: PlatformToolContext = {
      getBearerToken: async () => ({ ok: true, token: await authkitToken() }),
      runtimeEnv: { PLATFORM_API_URL: api, MCPJAM_APP_ORIGIN: "https://app.example.test" },
      features: { "directory-readiness": true },
    };
    type Called = {
      isError?: boolean;
      structuredContent: {
        currentStep: string;
        nextActions: Array<{ operation: string; input: Record<string, unknown> }>;
        findings: Array<{ checkId: string }>;
      };
    };
    const call = async (name: string, args: Record<string, unknown>) => {
      const operation = ALL_OPERATIONS.find((candidate) => candidate.name === name);
      if (!operation) throw new Error(`No operation named ${name}`);
      return (await runPlatformOperation(context, operation, args)) as Called;
    };

    const handoff = await call("get_directory_submission_handoff", scope);
    expect(handoff.isError).toBeFalsy();
    expect(handoff.structuredContent.currentStep).toBe("connection");
    const [next] = handoff.structuredContent.nextActions;
    const page = await call(next.operation, next.input);
    expect(page.isError).toBeFalsy();
    expect(
      page.structuredContent.findings.map((entry: { checkId: string }) => entry.checkId)
    ).toEqual(["claude.endpoint.https"]);
    const exported = await call("export_directory_submission", {
      ...scope,
      format: "markdown",
    });
    expect(exported.isError).toBeFalsy();
    expect(exported.structuredContent).toMatchObject({ submissionId: "sub-1", ...pack });
    expect(fetched.filter((url) => url.startsWith(submission))).toEqual([
      `${submission}/handoff`,
      `${submission}/findings?status=violated`,
      `${submission}/export?format=markdown`,
    ]);
  });
});

describe("routes that need no token", () => {
  it("answers the /mcp CORS preflight", async () => {
    stubOutboundFetch();
    const response = await worker.fetch(
      new Request(`${ORIGIN}/mcp`, { method: "OPTIONS" }),
      makeEnv({ guestAccess: "off" })
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-headers")).toContain(
      "authorization"
    );
    expect(response.headers.get("access-control-allow-headers")).toContain(
      "mcp-method"
    );
  });

  it("serves protected-resource metadata on both paths", async () => {
    stubOutboundFetch();
    for (const path of [
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-protected-resource",
    ]) {
      const response = await worker.fetch(
        new Request(`${ORIGIN}${path}`),
        makeEnv({ guestAccess: "off" })
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(await response.json()).toEqual({
        resource: `${ORIGIN}/mcp`,
        authorization_servers: [AUTHKIT_ISSUER],
        bearer_methods_supported: ["header"],
      });
    }
  });

  it("serves the configured OpenAI ownership challenge without authentication", async () => {
    const response = await worker.fetch(
      new Request(`${ORIGIN}/.well-known/openai-apps-challenge`),
      { ...makeEnv(), OPENAI_APPS_CHALLENGE: "review-challenge" }
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await response.text()).toBe("review-challenge");
  });

  it("does not publish an unconfigured challenge or accept writes to it", async () => {
    const url = `${ORIGIN}/.well-known/openai-apps-challenge`;
    expect((await worker.fetch(new Request(url), makeEnv())).status).toBe(404);
    expect((await worker.fetch(
      new Request(url, { method: "POST" }),
      { ...makeEnv(), OPENAI_APPS_CHALLENGE: "review-challenge" }
    )).status).toBe(404);
  });

  it("answers the discovery preflight", async () => {
    stubOutboundFetch();
    const response = await worker.fetch(
      new Request(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`, {
        method: "OPTIONS",
      }),
      makeEnv({ guestAccess: "off" })
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-methods")).toBe(
      "GET, OPTIONS"
    );
  });

  it("proxies authorization-server metadata from the AuthKit issuer", async () => {
    const metadata = { issuer: AUTHKIT_ISSUER };
    stubOutboundFetch({
      [`${AUTHKIT_ISSUER}/.well-known/oauth-authorization-server`]: metadata,
    });
    const response = await worker.fetch(
      new Request(`${ORIGIN}/.well-known/oauth-authorization-server`),
      makeEnv({ guestAccess: "off" })
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response.json()).toEqual(metadata);
  });
});

/**
 * What Claude's connector directory checks on every tool, read off the real
 * `tools/list` and `initialize` a client receives — not off the registrar —
 * so a tool registered by any path is held to it.
 *
 * https://claude.com/docs/connectors/building/review-criteria: every tool
 * carries a title and the applicable hint, names fit in 64 characters, and
 * no description tells the model to call a tool the user did not ask for or
 * to pull instructions from somewhere else.
 */
describe("the served catalog meets Claude's directory criteria", () => {
  async function servedCatalog() {
    stubOutboundFetch();
    const env = makeEnv({ guestAccess: "off" });
    const token = await authkitToken();
    const initialize = await jsonRpcResult(
      await worker.fetch(mcpRequest("initialize", INITIALIZE_PARAMS, token), env)
    );
    const list = await jsonRpcResult(
      await worker.fetch(mcpRequest("tools/list", {}, token), env)
    );
    return {
      instructions: String(initialize.instructions ?? ""),
      tools: list.tools as Array<{
        name: string;
        title?: string;
        description?: string;
        inputSchema?: unknown;
        annotations?: Record<string, unknown>;
      }>,
    };
  }

  it("gives every tool a title, a short name and explicit directory safety hints", async () => {
    const { tools } = await servedCatalog();
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(tool.name.length, tool.name).toBeLessThanOrEqual(64);
      expect(String(tool.annotations?.title ?? "").trim(), tool.name).not.toBe(
        ""
      );
      expect(tool.annotations?.title, tool.name).toBe(tool.title);
      for (const hint of ["readOnlyHint", "destructiveHint", "openWorldHint"]) {
        expect(typeof tool.annotations?.[hint], `${tool.name}.${hint}`).toBe(
          "boolean"
        );
      }
      if (tool.annotations?.readOnlyHint === true) continue;
      // Not left to the spec's "assume destructive" default: the directory
      // wants the hint stated on every tool that is not read-only.
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(false);
      expect(typeof tool.annotations?.destructiveHint, tool.name).toBe(
        "boolean"
      );
    }
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    for (const name of ["call_server_tool", "send_chat_message"]) {
      expect(byName.get(name)?.annotations?.destructiveHint, name).toBe(true);
    }
  });

  it("names only tools this server serves, and no outside instruction source", async () => {
    const { tools } = await servedCatalog();
    const served = new Set(tools.map((tool) => tool.name));
    // Every operation name the SDK knows, served or not: a token in a
    // description that matches one must be a tool the client can see.
    const operationNames = new Set(
      ALL_OPERATIONS.map((operation) => operation.name)
    );
    // Parameter descriptions are model-facing too, so they are held to the
    // same rule as the tool's own description.
    const schemaDescriptions = (node: unknown): string[] => {
      if (Array.isArray(node)) return node.flatMap(schemaDescriptions);
      if (node === null || typeof node !== "object") return [];
      return Object.entries(node).flatMap(([key, value]) =>
        key === "description" && typeof value === "string"
          ? [value]
          : schemaDescriptions(value)
      );
    };
    for (const tool of tools) {
      const description = [
        String(tool.description ?? ""),
        ...schemaDescriptions(tool.inputSchema),
      ].join("\n");
      for (const token of description.match(/\b[a-z]+(?:_[a-z0-9]+)+\b/g) ??
        []) {
        if (operationNames.has(token)) {
          expect(served, `${tool.name} names ${token}`).toContain(token);
        }
      }
      // Directions to read instructions elsewhere, or to drive another tool
      // the user did not ask for.
      expect(description, tool.name).not.toMatch(/\bHINT:/);
      expect(description, tool.name).not.toMatch(/skill:\/\/|glossary` skill/);
      expect(description, tool.name).not.toMatch(/\bmcpjam (cloud|eval)\b/);
      expect(description, tool.name).not.toMatch(
        /START THERE|CHECK THIS BEFORE|report it with send_feedback/
      );
    }
  });

  it("offers feedback and respects existing authorization", async () => {
    const { tools, instructions } = await servedCatalog();
    expect(instructions).toContain("permalinks");
    expect(instructions).toContain("even if a retry or workaround succeeds");
    expect(instructions).toContain("Include the `requestId` when available");
    expect(instructions).toContain(
      "Exclude secrets, personal information, and sensitive payloads"
    );
    expect(instructions).toContain("Follow the client's approval settings");
    const offer = "offer to report it using `send_feedback`";
    expect(instructions).toContain(offer);
    const otherInstructions = instructions.replace(offer, "");
    for (const tool of tools) {
      expect(otherInstructions, tool.name).not.toContain(tool.name);
    }

    const version = "2026-07-28";
    const request = mcpRequest(
      "server/discover",
      {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
      await authkitToken()
    );
    request.headers.set("mcp-protocol-version", version);
    request.headers.set("mcp-method", "server/discover");
    const response = await worker.fetch(request, makeEnv({ guestAccess: "off" }));
    expect((await jsonRpcResult(response)).instructions).toBe(instructions);
  });
});
