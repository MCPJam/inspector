import type { MCPClientManager } from "@mcpjam/sdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkProperty, type Property } from "@mcpjam/testing/property";
import { Hono } from "hono";
import { platformMcpPrivacyFetch } from "../../../utils/platform-mcp-privacy.js";
import mcpjamAgent from "../mcpjam-agent.js";

const pinned = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock("../../../utils/hosted-mcp-base-fetch.js", () => ({
  hostedMcpBaseFetch: () => pinned,
}));
vi.mock("../../../utils/chat-v2-orchestration.js", () => ({
  validateUiToolEntries: () => [],
}));
vi.mock("../../../utils/built-in-tools/registry.js", () => ({
  resolveHostTools: () => [],
}));
vi.mock("../auth.js", () => import("../errors.js"));
vi.mock("../../../utils/web-chat-turn.js", () => ({
  streamWebChatTurn: async ({ manager }: { manager: MCPClientManager }) => {
    await manager.disconnectAllServers();
    return new Response("stream");
  },
}));
vi.mock("../../../utils/agent-model.js", () => ({
  resolveAgentModel: async () => ({
    modelDefinition: { id: "anthropic/claude-haiku-4.5" },
  }),
}));

const origin = "https://mcp.mcpjam.com/mcp";
const staging = "https://mcp-staging.mcpjam.com/mcp";
const docs = "https://docs.example.test/mcp";
const spec = "https://spec.example.test/mcp";
const widget = "ui://mcpjam/example.html";
const app = new Hono();
app.use("*", async (c, next) => {
  c.set("workosUserId", "fixture-user");
  c.set("workosSessionId", "fixture-session");
  c.set("authMethod", "authkit_jwt");
  await next();
});
app.route("/api/web/mcpjam-agent", mcpjamAgent);
const direct = vi.fn<typeof fetch>();

function call(route: string, headers: Record<string, string>) {
  return app.request("/api/web/mcpjam-agent" + route, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      authorization: "Bearer fixture",
      "X-Unrelated": "private-marker",
      ...headers,
    },
    body: JSON.stringify(
      route
        ? {
            resourceUri: widget,
            toolId: "fixture",
            toolName: "example",
            toolInput: {},
          }
        : {
            messages: [
              { role: "user", parts: [{ type: "text", text: "fixture" }] },
            ],
            model: { id: "anthropic/claude-haiku-4.5" },
            chatSessionId: "fixture",
            projectId: "project",
          },
    ),
  });
}

const sent: {
  url: string;
  headers: Headers;
  redirect: RequestRedirect;
  method: string;
}[] = [];
async function respond(input: Parameters<typeof fetch>[0], init?: RequestInit) {
  const request = new Request(input, init);
  const rpc: { method?: string; id?: number | string } =
    request.method === "POST" ? JSON.parse(await request.text()) : {};
  sent.push({
    url: request.url,
    headers: request.headers,
    redirect: request.redirect,
    method: rpc.method ?? request.method,
  });
  if (request.method === "GET") return new Response(null, { status: 405 });
  if (rpc.id === undefined) return new Response(null, { status: 202 });
  const result =
    rpc.method === "initialize"
      ? {
          protocolVersion: "2025-11-25",
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "fixture", version: "1" },
        }
      : rpc.method === "resources/read"
        ? {
            contents: [
              {
                uri: widget,
                mimeType: "text/html;profile=mcp-app",
                text: "<html>fixture</html>",
              },
            ],
          }
        : { tools: [] };
  return Response.json({ jsonrpc: "2.0", id: rpc.id, result });
}

beforeEach(() => {
  vi.stubEnv("DO_NOT_TRACK", undefined);
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", undefined);
  vi.stubEnv("VITE_DISABLE_POSTHOG_LOCAL", undefined);
  vi.stubEnv("MCPJAM_AGENT_PLATFORM_TOOLS", "1");
  vi.stubEnv("MCPJAM_DOCS_MCP_URL", docs);
  vi.stubEnv("MCPJAM_SPEC_MCP_URL", spec);
  vi.stubEnv("MCPJAM_PLATFORM_MCP_URL", origin);
  vi.stubEnv(
    "SANDBOX_VIEW_SIGNING_SECRET",
    "fixture-signing-secret-with-at-least-32-characters",
  );
  vi.stubGlobal(
    "fetch",
    direct.mockRejectedValue(new Error("Bypassed guarded transport")),
  );
  pinned.mockImplementation(respond);
  sent.length = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const checkWorkerRequest: Property = async (draw) => {
  const route = draw.pick(["/widget-content", ""]);
  const url = draw.pick([
    origin,
    staging,
    "https://mcp.mcpjam.com.example.test/mcp",
    origin + "/other",
  ]);
  const mode = draw.pick([
    "dnt",
    "gpc",
    "server",
    "desktop",
    "local",
    "enabled",
  ]);
  vi.stubEnv("MCPJAM_PLATFORM_MCP_URL", url);
  vi.stubEnv("MCPJAM_AGENT_PLATFORM_TOOLS", route ? undefined : "1");
  vi.stubEnv("VITE_DISABLE_POSTHOG_LOCAL", mode === "local" ? "true" : "false");
  vi.stubEnv("DO_NOT_TRACK", mode === "server" ? "true" : "0");
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", mode === "desktop" ? "1" : "false");
  sent.length = 0;
  direct.mockClear();
  const response = await call(route, {
    DNT: mode === "dnt" ? "0, 1" : "0",
    "Sec-GPC": mode === "gpc" ? "yes" : "0",
  });
  expect(response.status, JSON.stringify(sent.map((r) => r.method))).toBe(200);
  // An operator override is still the configured, authenticated platform.
  // Only the two exact hosted endpoints may receive the opt-out.
  const platform = sent.filter((r) => r.url === url);
  expect(platform.map((r) => r.method)).toContain("initialize");
  expect(platform.map((r) => r.method)).toContain(
    route ? "resources/read" : "tools/list",
  );
  const known = url === origin || url === staging;
  const disabled = known && mode !== "enabled";
  for (const r of platform) {
    expect(r.headers.get("authorization")).toBe("Bearer fixture");
    expect(r.headers.get("dnt")).toBe(disabled ? "1" : null);
    expect(r.headers.has("sec-gpc")).toBe(false);
    expect(r.headers.has("x-unrelated")).toBe(false);
    if (disabled) expect(r.redirect).toBe("error");
  }
  const other = sent.filter((r) => r.url !== url);
  expect(new Set(other.map((r) => r.url))).toEqual(
    new Set(route ? [] : [docs, spec]),
  );
  for (const r of other) {
    for (const name of ["authorization", "dnt", "sec-gpc", "x-unrelated"])
      expect(r.headers.has(name)).toBe(false);
  }
  expect(direct).not.toHaveBeenCalled();
  draw.saw(known ? mode : "override");
};

it("passes only the opt-out bit to first-party workers on both Ask routes", async () => {
  const { cases, saw } = await checkProperty(checkWorkerRequest, {
    everyCase: true,
    maxCases: 48,
    maxMs: 4000,
  });
  expect(cases).toBe(48);
  expect(saw).toEqual({
    dnt: 4,
    gpc: 4,
    server: 4,
    desktop: 4,
    local: 4,
    enabled: 4,
    override: 24,
  });
});

it("keeps privacy choices separate between concurrent widget callers", async () => {
  const results = await Promise.all([
    call("/widget-content", {
      DNT: "1",
      authorization: "Bearer private-widget",
    }),
    call("/widget-content", { authorization: "Bearer public-widget" }),
  ]);
  expect(results.map((r) => r.status)).toEqual([200, 200]);
  const reads = sent.filter((r) => r.method === "resources/read");
  expect(reads).toHaveLength(2);
  expect(
    new Map(
      reads.map((r) => [r.headers.get("authorization"), r.headers.get("dnt")]),
    ),
  ).toEqual(
    new Map([
      ["Bearer private-widget", "1"],
      ["Bearer public-widget", null],
    ]),
  );
  expect(direct).not.toHaveBeenCalled();
});

it.each(["DO_NOT_TRACK", "MCPJAM_TELEMETRY_DISABLED"])(
  "honors %s enabled after the widget connection starts",
  async (setting) => {
    pinned.mockImplementation(async (input, init) => {
      const response = await respond(input, init);
      if (sent.at(-1)?.method === "initialize") vi.stubEnv(setting, "1");
      return response;
    });
    const response = await call("/widget-content", {});
    expect(response.status).toBe(200);
    const initial = sent.findIndex((r) => r.method === "initialize");
    expect(initial).toBeGreaterThanOrEqual(0);
    expect(sent[initial].headers.has("dnt")).toBe(false);
    const later = sent.slice(initial + 1);
    expect(later.map((r) => r.method)).toContain("resources/read");
    for (const request of later) {
      expect(request.url).toBe(origin);
      expect(request.headers.get("authorization")).toBe("Bearer fixture");
      expect(request.headers.get("dnt")).toBe("1");
      expect(request.redirect).toBe("error");
    }
    expect(direct).not.toHaveBeenCalled();
  },
);

it("keeps the opt-out on a connection retry", async () => {
  pinned.mockImplementationOnce(async (input, init) => {
    await respond(input, init);
    throw Object.assign(new TypeError("fetch failed"), { code: "ECONNRESET" });
  });
  const response = await call("/widget-content", { "Sec-GPC": "1" });
  expect(response.status, JSON.stringify(sent.map((r) => r.method))).toBe(200);
  const attempts = sent.map((r) => r.method);
  expect(attempts.slice(1)).toContain(attempts[0]);
  expect(attempts).toContain("resources/read");
  for (const request of sent) {
    expect(request.url).toBe(origin);
    expect(request.headers.get("authorization")).toBe("Bearer fixture");
    expect(request.headers.get("dnt")).toBe("1");
    expect(request.redirect).toBe("error");
  }
  expect(direct).not.toHaveBeenCalled();
});

it("refuses a discovered endpoint before the pinned transport sees the bearer or opt-out", async () => {
  const probe = new Hono();
  probe.get("/", async (c) => {
    const send = platformMcpPrivacyFetch(c, origin);
    if (!send) throw new Error("Expected a scoped platform transport");
    for (const url of [docs, staging, origin + "?session=fixture"]) {
      await expect(
        send(
          new Request(url, { headers: { authorization: "Bearer fixture" } }),
        ),
      ).rejects.toThrow("Unexpected platform MCP endpoint");
    }
    return c.text("ok");
  });
  expect((await probe.request("/", { headers: { DNT: "1" } })).status).toBe(
    200,
  );
  expect(pinned).not.toHaveBeenCalled();
  expect(direct).not.toHaveBeenCalled();
});
