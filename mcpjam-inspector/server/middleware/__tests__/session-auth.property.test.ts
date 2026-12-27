import { afterEach, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { sessionAuthMiddleware } from "../session-auth.js";
import { generateSessionToken } from "../../services/session-token.js";
import { tunnelManager } from "../../services/tunnel-manager.js";

/**
 * Who may call which local route. Written out on purpose: a route that needs
 * no session is a decision, and making one means changing this list too.
 */
const PUBLIC_ROUTES = [
  "/api/mcp/health",
  "/api/apps/health",
  "/api/apps/mcp-apps/sandbox-proxy",
  "/api/session-token",
  "/api/mcp/models",
  "/api/mcp/xaa/authorize",
  "/api/mcp/xaa/authorize/confirm",
  "/api/mcp/xaa/token",
  "/api/mcp/xaa/userinfo",
];
const PUBLIC_FOLDERS = [
  "/api/web",
  "/api/v1",
  "/api/web-clients/accounts",
  "/api/web-clients/reconnect",
  "/api/apps/files/file",
  "/api/mcp/xaa/.well-known",
  "/api/cli/auth",
  "/api/slack/link",
  "/api/surface-link",
  "/api/internal/server-connections",
  "/api/internal/evals",
  "/api/internal/chat-stage",
  "/api/internal/agent-turns",
  "/api/internal/events",
  "/api/mcp/events/hooks",
  "/api/internal/hosted-browser",
];
/** Routes a browser opens with EventSource, which cannot send a header. */
const STREAMS = [
  "/api/mcp/servers/rpc/stream",
  "/api/mcp/events/stream",
  "/api/mcp/elicitation/stream",
  "/api/mcp/subscriptions/stream",
  "/api/mcp/subscribe",
];
const STREAM_FOLDERS = ["/api/mcp/adapter-http", "/api/mcp/manager-http"];
const PRIVATE = [
  "/api/mcp/servers",
  "/api/mcp/oauth/callback",
  "/api/mcp/xaa/token-exchange",
  "/api/apps/files/upload-file",
  "/api/web-clients/local-connectors",
  "/api/internal",
  "/api/",
];

function route(draw: Draw): { path: string; open: boolean; stream: boolean } {
  const kind = draw.pick([
    "private",
    "public route",
    "public folder",
    "stream",
    "stream folder",
    "page",
  ] as const);
  if (kind === "private") {
    return { path: draw.pick(PRIVATE), open: false, stream: false };
  }
  if (kind === "page") {
    const path = draw.pick(["/", "/health", "/assets/a.js", "/apix", "/api"]);
    return { path, open: true, stream: false };
  }
  // The exact path, one below it, and a neighbour that starts the same.
  const end = draw.pick(["", "/child", "-other", "-other/child"] as const);
  if (kind === "public route" || kind === "stream") {
    const routes = kind === "stream" ? STREAMS : PUBLIC_ROUTES;
    const path = draw.pick(routes) + end;
    const listed = routes.includes(path);
    return {
      path,
      open: listed && kind === "public route",
      stream: listed && kind === "stream",
    };
  }
  const inside = end === "/child";
  return kind === "stream folder"
    ? { path: draw.pick(STREAM_FOLDERS) + end, open: false, stream: inside }
    : { path: draw.pick(PUBLIC_FOLDERS) + end, open: inside, stream: false };
}

const app = new Hono();
app.use("*", sessionAuthMiddleware);
app.all("*", (c) => c.text(c.get("bridgeCaller") ?? "anyone"));

afterEach(() => vi.restoreAllMocks());

it("lets a caller in only with a session, unless the route is on the list", async () => {
  const token = generateSessionToken();
  const report = await checkProperty(
    async (draw) => {
      const { path, open, stream } = route(draw);
      const method = draw.pick(["GET", "POST", "OPTIONS"]);
      const header = draw.pick([
        undefined,
        `Bearer ${token}`,
        `Bearer ${token}x`,
        "Bearer ",
        `Basic ${token}`,
        token,
      ]);
      const query = draw.pick([undefined, token, "wrong"]);

      const response = await app.request(
        `${path}${query === undefined ? "" : `?_token=${query}`}`,
        { method, headers: header ? { "X-MCP-Session-Auth": header } : {} },
      );
      const said = response.headers.get("X-MCPJam-Session");
      const caller = response.status === 200 ? await response.text() : null;
      draw.note(`${method} ${path}, header ${header}, query ${query}`);
      draw.note(`gave ${response.status} ${caller ?? said}`);

      if (open || method === "OPTIONS") {
        draw.saw("open to anyone");
        return caller === "anyone" ? undefined : "a listed route stays open";
      }
      const sent = header?.startsWith("Bearer " + token)
        ? header.slice("Bearer ".length)
        : stream
          ? query
          : undefined;
      draw.saw(sent === token ? "let in" : "kept out");
      if (sent === token) {
        return caller === "local" ? undefined : "a session opens the route";
      }
      if (response.status !== 401) return "nothing else opens it";
      if (said !== (sent ? "invalid" : "missing")) {
        return "the page learns whether to send a token or get a new one";
      }
      const refusal = await response.json();
      const expected = {
        error: "Unauthorized",
        message: sent ? "Invalid session token." : "Session token required.",
        hint: sent
          ? "Try refreshing the page to get a new token."
          : stream
            ? "SSE endpoints require ?_token=<token> query parameter"
            : "Include X-MCP-Session-Auth: Bearer <token> header",
      };
      if (JSON.stringify(refusal) !== JSON.stringify(expected)) {
        return "the caller is told what was wrong and how to send a token";
      }
    },
    { everyCase: true, maxCases: 20_000 },
  );
  expect(report.saw["let in"]).toBeGreaterThan(300);
  expect(report.saw["kept out"]).toBeGreaterThan(2_000);
});

it("lets a tunnel reach its own server and no other", async () => {
  const token = generateSessionToken();
  vi.spyOn(tunnelManager, "verifyTunnelSecret").mockImplementation(
    (kind, id, secret) =>
      kind === "adapter-http" && id === "my server" && secret === "right",
  );
  await checkProperty(
    async (draw) => {
      const bridge = draw.pick(["adapter-http", "manager-http"]);
      const server = draw.pick(["my%20server", "other", "%zz"]);
      const rest = draw.pick(["", "/", "/messages"]);
      const query = draw.pick(["k=right", "k=wrong", "k=", "k=right&k=right"]);
      const session = draw.pick([false, true]);
      const path = `/api/mcp/${bridge}/${server}${rest}?${query}`;
      const response = await app.request(path, {
        headers: session ? { "X-MCP-Session-Auth": `Bearer ${token}` } : {},
      });
      const caller = response.status === 200 ? await response.text() : null;
      draw.note(`${path}, session ${session}, gave ${caller}`);

      const expected =
        bridge === "manager-http"
          ? session
            ? "local"
            : null
          : server === "my%20server" && query === "k=right"
            ? "tunnel"
            : null;
      if (caller !== expected) {
        return "one right secret for this server, or no entry at all";
      }
      if (caller === null) {
        const { error } = (await response.json()) as { error: string };
        if (response.status !== 401 || error !== "Unauthorized") {
          return "a refusal says so";
        }
      }
    },
    { everyCase: true, maxCases: 1_000 },
  );
});
