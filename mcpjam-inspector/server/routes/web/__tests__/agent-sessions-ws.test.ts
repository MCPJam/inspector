import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { Hono } from "hono";
import { createNodeWebSocket } from "@hono/node-ws";

/**
 * Integration tests for GET /api/web/agent-sessions over a real http.Server
 * and a real `ws` client. The agent stack below the socket is real too (the
 * session manager, the SQLite store, the ACP client and the SDK's agent side),
 * except that the CLI "process" is an in-memory pipe pair: no process starts.
 *
 * As in local-computer-terminal.test.ts, the app is a BARE Hono app, so the
 * global origin middleware is not in play and the handler's own Origin check
 * (which also rejects an ABSENT Origin) is what is exercised.
 */

const configState = vi.hoisted(() => ({ enabled: true }));
vi.mock("../../../config.js", async () => {
  const actual = await vi.importActual<typeof import("../../../config.js")>(
    "../../../config.js",
  );
  return {
    ...actual,
    get LOCAL_AGENT_SESSIONS_ENABLED() {
      return configState.enabled;
    },
  };
});
const consentState = vi.hoisted(() => ({ fingerprint: "a".repeat(64) }));
vi.mock("../../../utils/computers/local-consent.js", () => ({
  getLocalConsentFingerprint: async () => consentState.fingerprint,
}));

import {
  AgentServerFrameSchema,
  type AgentServerFrame,
} from "../../../../shared/agent-session-protocol.js";
import {
  createAgentSessionsWsHandler,
  resetAgentSessionsShutdownForTests,
} from "../agent-sessions-ws.js";
import { createProcessAgentConnectionFactory } from "../../../utils/agent-sessions/agent-connection.js";
import { agentCliDefinition } from "../../../utils/agent-sessions/agent-registry.js";
import type { AgentCliExit } from "../../../utils/agent-sessions/cli-supervisor.js";
import type { AgentSessionRuntime } from "../../../utils/agent-sessions/runtime.js";
import { AgentSessionManager } from "../../../utils/agent-sessions/session-manager.js";
import { AgentSessionStore } from "../../../utils/agent-sessions/store.js";
import {
  issueLocalNonce,
  resetLocalTerminalNoncesForTests,
} from "../../../utils/computers/local-terminal-auth.js";
import {
  ALLOW_DENY,
  inMemoryStdio,
  serveFakeAgent,
} from "../../../utils/agent-sessions/__tests__/helpers/fake-acp-agent.js";

const ALLOWED_ORIGIN = "http://localhost:5173";
const FINGERPRINT = "a".repeat(64);

let dir: string;
let store: AgentSessionStore;
let runtime: AgentSessionRuntime;
let server: { port: number; close: () => Promise<void> };
const sockets: WebSocket[] = [];

/** A runtime whose agents are in-memory fake ACP agents. */
function makeRuntime(): AgentSessionRuntime {
  const manager = new AgentSessionManager({
    store,
    connect: createProcessAgentConnectionFactory({
      launch: async () => {
        const stdio = inMemoryStdio();
        serveFakeAgent(stdio.agentStream, async (turn) => {
          const answer = await turn.requestPermission("t1", "Run tests", ALLOW_DENY);
          await turn.update({
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: `${turn.text}: ${answer.outcome.outcome}`,
            },
          });
          return "end_turn";
        });
        let exit!: (value: AgentCliExit) => void;
        const exited = new Promise<AgentCliExit>((resolve) => {
          exit = resolve;
        });
        return {
          pid: 1,
          stdin: stdio.stdin,
          stdout: stdio.stdout,
          stderrTail: () => "",
          exited,
          stop: async () => {
            exit({ exitCode: 0, signal: null });
            return "graceful";
          },
        };
      },
      resolveCli: (id) => ({
        definition: agentCliDefinition(id),
        executable: "/opt/bin/fake-acp",
      }),
      env: () => ({}),
    }),
  });
  return { manager, shutdown: () => manager.shutdown() };
}

async function startServer(): Promise<{ port: number; close: () => Promise<void> }> {
  const app = new Hono();
  const { upgradeWebSocket, injectWebSocket } = createNodeWebSocket({ app });
  app.get(
    "/api/web/agent-sessions",
    createAgentSessionsWsHandler(upgradeWebSocket, {
      getRuntime: async () => runtime,
    }),
  );
  const httpServer = http.createServer();
  injectWebSocket(httpServer);
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  return {
    port: (httpServer.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        httpServer.closeAllConnections?.();
        httpServer.close(() => resolve());
      }),
  };
}

function mint(projectId = "proj_1", kind: "agent-sessions" | "terminal" = "agent-sessions") {
  return issueLocalNonce({ kind, projectId, consentFingerprint: FINGERPRINT }).nonce;
}

/** A connected client that records every server frame. */
function connect(nonce: string, origin: string | null = ALLOWED_ORIGIN) {
  const ws = new WebSocket(
    `ws://127.0.0.1:${server.port}/api/web/agent-sessions`,
    [nonce],
    origin === null ? {} : { origin },
  );
  sockets.push(ws);
  const frames: AgentServerFrame[] = [];
  ws.on("message", (data) => {
    frames.push(AgentServerFrameSchema.parse(JSON.parse(data.toString())));
  });
  let seq = 0;
  return {
    ws,
    frames,
    send: (sessionId: string | null, channel: string, payload: object) =>
      ws.send(JSON.stringify({ sessionId, channel, seq: ++seq, payload })),
    opened: new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    }),
    closed: new Promise<{ code: number; reason: string }>((resolve) => {
      ws.once("close", (code, reason) => resolve({ code, reason: reason.toString() }));
    }),
    next: (match: (frame: AgentServerFrame) => boolean) =>
      vi.waitFor(
        () => {
          const found = frames.find(match);
          if (!found) throw new Error("frame not received yet");
          return found;
        },
        { timeout: 5_000, interval: 10 },
      ),
  };
}

const isEvent = (type: string) => (frame: AgentServerFrame) =>
  frame.payload.type === "event" && frame.payload.event.type === type;
const isState = (state: string) => (frame: AgentServerFrame) =>
  frame.payload.type === "event" &&
  frame.payload.event.type === "state_changed" &&
  frame.payload.event.state === state;

beforeEach(async () => {
  vi.stubEnv("ALLOWED_ORIGINS", ALLOWED_ORIGIN);
  configState.enabled = true;
  consentState.fingerprint = FINGERPRINT;
  resetLocalTerminalNoncesForTests();
  resetAgentSessionsShutdownForTests();
  dir = mkdtempSync(join(tmpdir(), "mcpjam-agent-sessions-ws-"));
  store = await AgentSessionStore.open(join(dir, "sessions.sqlite"));
  runtime = makeRuntime();
  server = await startServer();
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  await runtime.shutdown();
  await server.close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe("agent sessions WS: handshake", () => {
  it("rejects an absent Origin", async () => {
    const client = connect(mint(), null);
    expect((await client.closed).code).toBe(4401);
  });

  it("rejects a disallowed Origin", async () => {
    const client = connect(mint(), "https://evil.example");
    expect((await client.closed).code).toBe(4401);
  });

  it("rejects an unknown nonce and a nonce minted for the terminal", async () => {
    expect((await connect("not-a-nonce").closed).code).toBe(4401);
    expect((await connect(mint("proj_1", "terminal")).closed).code).toBe(4401);
  });

  it("rejects a replayed nonce", async () => {
    const nonce = mint();
    const first = connect(nonce);
    await first.opened;
    first.send(null, "control", { type: "list_agents" });
    await first.next((frame) => frame.payload.type === "agents");
    const replay = connect(nonce);
    expect((await replay.closed).code).toBe(4401);
  });

  it("rejects a nonce whose consent was revoked or rotated", async () => {
    const nonce = mint();
    consentState.fingerprint = "b".repeat(64);
    expect((await connect(nonce).closed).code).toBe(4401);
  });

  it("closes with 4503 when the feature is off", async () => {
    configState.enabled = false;
    const client = connect(mint());
    const closed = await client.closed;
    expect(closed.code).toBe(4503);
    expect(client.frames[0]?.payload).toMatchObject({
      type: "error",
      code: "unavailable",
    });
  });
});

describe("agent sessions WS: sessions", () => {
  it("creates a session, round-trips an approval, and resumes after a reconnect", async () => {
    const client = connect(mint());
    await client.opened;
    client.send(null, "control", {
      type: "create_session",
      requestId: "r1",
      cli: "codex",
      cwd: dir,
    });
    const created = await client.next(
      (frame) => frame.payload.type === "session_created",
    );
    const sessionId = created.sessionId ?? "";
    expect(created.payload).toMatchObject({ requestId: "r1" });
    await client.next(isState("running"));

    client.send(sessionId, "chat", { type: "prompt", text: "test it" });
    const request = await client.next(isEvent("permission_request"));
    expect(request.channel).toBe("approval");
    if (request.payload.type !== "event") throw new Error("expected an event");
    const requestEvent = request.payload.event;
    if (requestEvent.type !== "permission_request") throw new Error("expected a request");
    await client.next(isState("awaiting_approval"));

    client.send(sessionId, "approval", {
      type: "approval_decision",
      requestId: requestEvent.requestId,
      outcome: { outcome: "selected", optionId: "allow" },
    });
    const reply = await client.next(isEvent("agent_message_chunk"));
    expect(reply.channel).toBe("chat");
    expect(reply.payload).toMatchObject({
      event: { text: "test it: selected" },
    });
    await client.next(isEvent("turn_end"));

    // Seqs arrive strictly increasing with no gaps.
    const seqs = client.frames
      .filter((frame) => frame.payload.type === "event")
      .map((frame) => frame.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));

    const lastSeen = request.seq;
    client.ws.close();
    await client.closed;

    const again = connect(mint());
    await again.opened;
    again.send(sessionId, "control", { type: "resume", afterSeq: lastSeen });
    const done = await again.next(
      (frame) => frame.payload.type === "replay_complete",
    );
    const replayed = again.frames
      .filter((frame) => frame.payload.type === "event")
      .map((frame) => frame.seq);
    expect(replayed).toEqual(seqs.filter((seq) => seq > lastSeen));
    expect(done.payload).toMatchObject({
      session: { id: sessionId, state: "running", lastSeq: seqs.at(-1) },
    });

    again.send(sessionId, "control", { type: "stop" });
    await again.next(isState("stopped"));
  });

  it("keeps each project's sessions to itself", async () => {
    const owner = connect(mint("proj_1"));
    await owner.opened;
    owner.send(null, "control", {
      type: "create_session",
      requestId: "r1",
      cli: "codex",
      cwd: dir,
    });
    const created = await owner.next(
      (frame) => frame.payload.type === "session_created",
    );
    const other = connect(mint("proj_2"));
    await other.opened;
    other.send(created.sessionId, "control", { type: "resume", afterSeq: 0 });
    other.send(created.sessionId, "chat", { type: "prompt", text: "hi" });
    await vi.waitFor(() =>
      expect(
        other.frames.filter(
          (frame) =>
            frame.payload.type === "error" &&
            frame.payload.code === "unknown_session",
        ),
      ).toHaveLength(2),
    );
    expect(other.frames.some((frame) => frame.payload.type === "event")).toBe(false);
  });

  it("answers malformed frames and bad requests with error frames", async () => {
    const client = connect(mint());
    await client.opened;
    client.ws.send("not json");
    client.send("s1", "control", { type: "prompt", text: "wrong channel" });
    client.send(null, "control", {
      type: "create_session",
      requestId: "r",
      cli: "codex",
      cwd: join(dir, "missing"),
    });
    await vi.waitFor(() =>
      expect(
        client.frames.map((frame) =>
          frame.payload.type === "error" ? frame.payload.code : frame.payload.type,
        ),
      ).toEqual(["invalid_frame", "invalid_frame", "invalid_cwd"]),
    );
  });

  it("lists the registered agents", async () => {
    const client = connect(mint());
    await client.opened;
    client.send(null, "control", { type: "list_agents" });
    const agents = await client.next((frame) => frame.payload.type === "agents");
    expect(agents.payload).toMatchObject({
      agents: expect.arrayContaining([
        expect.objectContaining({ id: "claude-code", displayName: "Claude Code" }),
      ]),
    });
  });
});
