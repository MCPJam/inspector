/**
 * What stands behind the real Inspector server: the backend's HTTP routes, a
 * scripted model (`/stream`) and a made-up MCP server. All on loopback. A
 * reply can be held and released, so an interruption lands while it is due.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import { emptyHostConfigInputV2 } from "@mcpjam/sdk/host-config/templates";
import { canonical, Journal } from "./journal";
import { PROJECTS } from "./data";

export type Hold = {
  /** Resolves when the request being held has reached the stand-in. */
  arrived: Promise<void>;
  /** How many requests matched, held or not, since the hold was placed. */
  count: () => number;
  release: () => void;
  /** The server gave up on the held request before it was answered. */
  dropped: () => boolean;
};

const UNRECORDED = new Set([
  "/public/host-catalog",
  "/v1/models",
  "/tokenizer/count",
  "/guest/session",
  "/ingest-chat",
  "/computers/data-plane-url",
  "/ingest-partial-turn",
  "/api/action",
  "/direct-chat/detail",
]);

/** The parts of a request body the stand-in reads. */
type Body = {
  projectId: string;
  hostId: string;
  serverIds: string[];
  path: string;
  args: Body[];
  id?: unknown;
  method: string;
  params: { protocolVersion: string; arguments?: { text?: string } };
  messages: string | Message[];
  sessionMessages?: Message[];
  chatSessionId?: string;
  turnId?: string;
  turnTraceUpdateId?: string;
  turnTraceExpectedPreviousUpdateId?: string | null;
};
type Message = { role: string; content: string | { text?: string }[] };

type Kind = "connect" | "tool" | "chat" | "switch";

export class StandIn {
  journal = new Journal(null);
  /** Requests nothing here knows how to answer. */
  unexpected: string[] = [];
  /** Chat turns the server handed the backend to keep. */
  stored: { projectId: string; turn: string }[] = [];
  /** When the last request of the recording arrived, for `quiet`. */
  lastAt = 0;
  private server: Server | undefined;
  private holds = new Map<
    Kind,
    {
      open: Promise<void>;
      arrive: () => void;
      count: number;
      dropped: boolean;
    }
  >();

  reset(journal: Journal) {
    this.journal = journal;
    this.unexpected = [];
    this.stored = [];
    this.holds.clear();
  }

  hold(kind: Kind): Hold {
    let release!: () => void;
    let arrive!: () => void;
    const open = new Promise<void>((resolve) => (release = resolve));
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    const entry = { open, arrive, count: 0, dropped: false };
    this.holds.set(kind, entry);
    return {
      arrived,
      release,
      count: () => entry.count,
      dropped: () => entry.dropped,
    };
  }

  async wait(kind: Kind) {
    const hold = this.holds.get(kind);
    if (!hold) return;
    hold.count++;
    hold.arrive();
    await hold.open;
  }

  async start(port: number) {
    this.server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const body = await readBody(req);
      const channel = url.pathname.startsWith("/mcp/") ? "mcp" : "backend";
      // A model turn closed unanswered: the server has noticed its page left.
      if (url.pathname === "/stream")
        res.on("close", () => {
          const hold = this.holds.get("chat");
          if (hold && !res.writableEnded) hold.dropped = true;
        });
      const live = await this.answer(req.method ?? "GET", url, body);
      if (!live) {
        this.unexpected.push(`${req.method} ${url.pathname}`);
        res.writeHead(404, { "content-type": "application/json" }).end("{}");
        return;
      }
      // The inspection snapshot is a fire-and-forget report with a clock in it.
      // A saved turn counts too: the cell reads them all once it is quiet.
      if (!UNRECORDED.has(url.pathname) || url.pathname === "/ingest-chat")
        this.lastAt = Date.now();
      const { status, reply } =
        UNRECORDED.has(url.pathname) ||
        body?.path === "serverInspections:recordFromConnect"
          ? live
          : this.journal.exchange(
              channel,
              `${req.method} ${url.pathname} ${JSON.stringify(canonical(body))}`,
              live,
            );
      if (url.pathname === "/stream") {
        res.writeHead(status, {
          "content-type": "text/event-stream",
          "x-vercel-ai-ui-message-stream": "v1",
        });
        res.end(
          [
            ...(reply as unknown[]).map((chunk) => JSON.stringify(chunk)),
            "[DONE]",
          ]
            .map((data) => `data: ${data}\n\n`)
            .join(""),
        );
        return;
      }
      // A JSON-RPC reply answers this run's request id, not the recorded one.
      if (channel === "mcp" && typeof reply === "object" && reply)
        if (body?.id !== undefined) (reply as { id: unknown }).id = body.id;
      res.writeHead(status, { "content-type": "application/json" });
      res.end(reply === null ? "" : JSON.stringify(reply));
    });
    await new Promise<void>((resolve) =>
      this.server!.listen(port, "127.0.0.1", resolve),
    );
  }

  async stop() {
    this.server?.closeAllConnections();
    await new Promise((resolve) => this.server?.close(resolve));
  }

  private async answer(
    method: string,
    url: URL,
    body: Body,
  ): Promise<{ status: number; reply: unknown } | null> {
    // Nothing here has a computer.
    if (url.pathname === "/computers/data-plane-url")
      return { status: 404, reply: {} };
    if (url.pathname === "/ingest-partial-turn")
      return { status: 200, reply: { ok: true } };
    if (url.pathname.startsWith("/mcp/")) {
      if (method !== "POST") return { status: 405, reply: null };
      return this.mcp(url.pathname.slice("/mcp/".length), body);
    }
    // Boot and bookkeeping reads. Their timing is the server's own, so they
    // are answered and left out of the recording (see `UNRECORDED`).
    if (url.pathname === "/public/host-catalog")
      return { status: 404, reply: {} };
    if (url.pathname === "/v1/models")
      return { status: 200, reply: { data: [] } };
    if (url.pathname === "/tokenizer/count")
      return { status: 200, reply: { ok: true, count: 0, tokenCount: 0 } };
    if (url.pathname === "/guest/session") return { status: 204, reply: null };
    if (url.pathname === "/agent-browser/assert_web_writable")
      return { status: 200, reply: { ok: true, writable: true } };
    // The server's own Convex calls (`ConvexHttpClient`).
    if (url.pathname === "/api/action")
      return { status: 200, reply: { status: "success", value: null } };
    if (url.pathname === "/direct-chat/detail")
      return { status: 404, reply: { ok: false } };
    if (url.pathname === "/api/mutation" || url.pathname === "/api/query") {
      const value = convexValue(body.path, body.args?.[0]);
      if (value === undefined) return null;
      return { status: 200, reply: { status: "success", value } };
    }
    if (url.pathname === "/ingest-chat") {
      const turn = JSON.stringify(body.sessionMessages ?? []);
      this.stored.push({ projectId: body.projectId, turn });
      return { status: 200, reply: savedTurn(body) };
    }
    if (url.pathname === "/web/host/runtime-config") {
      const project = PROJECTS.find((p) => p.hostId === body.hostId);
      if (!project) return null;
      return {
        status: 200,
        reply: {
          ok: true,
          config: runtimeConfig(project),
        },
      };
    }
    if (url.pathname === "/web/authorize-project") {
      const project = PROJECTS.find((p) => p.id === body.projectId);
      if (!project) return null;
      return {
        status: 200,
        reply: {
          projectRole: "admin",
          chatEnvironmentVersion: 1,
          organizationId: project.organizationId,
        },
      };
    }
    if (url.pathname === "/web/authorize-batch-local") {
      const project = PROJECTS.find((p) => p.id === body.projectId);
      if (!project) return null;
      return {
        status: 200,
        reply: {
          organizationId: project.organizationId,
          isAnonymous: false,
          results: Object.fromEntries(
            (body.serverIds as string[]).map((id) => [
              id,
              id === project.serverId
                ? {
                    ok: true,
                    role: "admin",
                    accessLevel: "project_member",
                    permissions: { chatOnly: false },
                    serverConfig: {
                      transportType: "http",
                      url: project.mcpUrl,
                      headers: {},
                      useOAuth: false,
                    },
                  }
                : {
                    ok: false,
                    status: 403,
                    code: "FORBIDDEN",
                    message: "Not this project's server",
                  },
            ]),
          ),
        },
      };
    }
    if (url.pathname === "/stream" && method === "POST") {
      await this.wait("chat");
      return { status: 200, reply: scriptedTurn(body) };
    }
    return null;
  }

  private async mcp(slug: string, message: Body) {
    const project = PROJECTS.find((p) => p.slug === slug);
    if (!project) return null;
    const ok = (result: unknown) => ({
      status: 200,
      reply: { jsonrpc: "2.0", id: message.id, result },
    });
    switch (message.method) {
      case "initialize":
        await this.wait("connect");
        return ok({
          protocolVersion: message.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: project.serverName, version: "1.0.0" },
        });
      case "notifications/initialized":
      case "notifications/cancelled":
        return { status: 202, reply: null };
      case "ping":
        return ok({});
      case "tools/list":
        return ok({
          tools: [
            {
              name: project.tool,
              description: `Echo for ${project.name}`,
              inputSchema: {
                type: "object",
                properties: { text: { type: "string" } },
                required: ["text"],
              },
            },
          ],
        });
      case "tools/call":
        await this.wait("tool");
        return ok({
          content: [
            {
              type: "text",
              text: `${project.name} echoed ${message.params.arguments?.text}`,
            },
          ],
        });
      default:
        return {
          status: 200,
          reply: {
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32601, message: "Method not found" },
          },
        };
    }
  }
}

/** The receipt the server waits for before it calls a turn saved. */
function savedTurn(body: Body) {
  const sessionId = "session_scripted";
  return {
    ok: true,
    sessionId,
    version: 1,
    turnTraceReceipt: {
      chatSessionId: body.chatSessionId,
      sessionId,
      turnId: body.turnId,
      updateId: body.turnTraceUpdateId,
      previousUpdateId: body.turnTraceExpectedPreviousUpdateId,
    },
  };
}

/** What the server asks Convex for while preparing a turn. */
function convexValue(path: string, args: Body): unknown {
  const project = PROJECTS.find((p) => p.id === args?.projectId);
  switch (path) {
    case "serverInspections:recordFromConnect":
      return null;
    case "projectEnvironments:ensureAdhocEnvironment":
      return (
        project && {
          environment: { environmentId: `environment_${project.slug}` },
          created: false,
        }
      );
    case "projectEnvironments:resolveEnvironmentForRuntime":
      return (
        project && {
          environmentRef: {
            environmentId: `environment_${project.slug}`,
            name: "Client defaults",
            revision: 1,
          },
          environmentOrigin: "adhoc",
          host: {
            hostId: project.hostId,
            runtimeConfig: runtimeConfig(project),
          },
          servers: { effectiveServerIds: [] },
        }
      );
    case "hostConfigsV2:getProjectDefault":
      return null;
    default:
      return undefined;
  }
}

function runtimeConfig(project: (typeof PROJECTS)[number]) {
  return {
    ...emptyHostConfigInputV2({
      modelId: "anthropic/claude-haiku-4.5",
      systemPrompt: "You are a helpful assistant.",
      serverIds: [project.serverId],
    }),
    hostId: project.hostId,
    projectId: project.id,
  };
}

/** The model: it repeats the last prompt, so an answer names its question. */
function scriptedTurn(body: Body) {
  const messages: Message[] = Array.isArray(body.messages)
    ? body.messages
    : JSON.parse(body.messages);
  const last = [...messages].reverse().find((m) => m.role === "user");
  const prompt =
    typeof last?.content === "string"
      ? last.content
      : (last?.content ?? []).map((part) => part.text ?? "").join("");
  return [
    { type: "start", messageId: "msg_scripted" },
    { type: "start-step" },
    { type: "text-start", id: "text_scripted" },
    { type: "text-delta", id: "text_scripted", delta: `Reply to: ${prompt}` },
    { type: "text-end", id: "text_scripted" },
    { type: "finish-step" },
    { type: "finish", finishReason: "stop" },
  ];
}

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return text;
  }
}
