/**
 * The Inspector's side of one ACP (Agent Client Protocol) connection.
 *
 * Wraps `@agentclientprotocol/sdk`'s client app over a JSON-RPC stream (the
 * CLI's stdio in production, an in-memory pair in tests): `initialize`, one
 * `session/new`, then `session/prompt` turns. Everything the agent reports
 * comes out of `onEvent` already normalized, including the agent's
 * permission requests and their resolution, so the caller never sees ACP.
 *
 * The client advertises no filesystem or terminal capability: the agent reads
 * and writes files and runs commands itself, as the user, and asks before it
 * does through `session/request_permission`.
 */
import { randomUUID } from "node:crypto";
import {
  client as acpClient,
  methods,
  PROTOCOL_VERSION,
  type ClientConnection,
  type McpServer,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type Stream,
} from "@agentclientprotocol/sdk";
import type { AgentMcpServer } from "../../../shared/agent-session-protocol.js";
import type {
  AgentApprovalOutcome,
  AgentStopReason,
  AgentTraceEventBody,
} from "../../../shared/agent-session-trace.js";
import {
  normalizePermissionRequest,
  normalizeSessionUpdate,
} from "./trace-normalizer.js";

export interface AcpClientOptions {
  stream: Stream;
  /** Every normalized event, in the order the agent produced it. */
  onEvent: (event: AgentTraceEventBody) => void;
  /** Test seam for permission request ids. */
  newRequestId?: () => string;
}

interface PendingPermission {
  optionIds: ReadonlySet<string>;
  resolve: (response: RequestPermissionResponse) => void;
}

export function toAcpMcpServer(server: AgentMcpServer): McpServer {
  if (server.type === "http") {
    return {
      type: "http",
      name: server.name,
      url: server.url,
      headers: server.headers,
    };
  }
  return {
    name: server.name,
    command: server.command,
    args: server.args,
    env: server.env,
  };
}

export class AcpClient {
  private readonly connection: ClientConnection;
  private readonly onEvent: (event: AgentTraceEventBody) => void;
  private readonly newRequestId: () => string;
  private readonly pending = new Map<string, PendingPermission>();
  private agentSessionId: string | null = null;

  constructor(options: AcpClientOptions) {
    this.onEvent = options.onEvent;
    this.newRequestId = options.newRequestId ?? randomUUID;
    this.connection = acpClient({ name: "mcpjam-inspector" })
      .onNotification(methods.client.session.update, ({ params }) => {
        if (params.sessionId !== this.agentSessionId) return;
        const event = normalizeSessionUpdate(params.update);
        if (event) this.onEvent(event);
      })
      .onRequest(methods.client.session.requestPermission, ({ params, signal }) =>
        this.awaitPermission(params, signal),
      )
      .connect(options.stream);
  }

  /** Resolves when the underlying connection closes, for any reason. */
  get closed(): Promise<void> {
    return this.connection.closed;
  }

  /** `initialize` and `session/new`. Returns the agent's session id. */
  async start(options: {
    cwd: string;
    mcpServers: readonly AgentMcpServer[];
  }): Promise<string> {
    await this.connection.agent.request(methods.agent.initialize, {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: {
        name: "mcpjam-inspector",
        title: "MCPJam Inspector",
        version: process.env.MCPJAM_INSPECTOR_VERSION ?? "dev",
      },
    });
    const session = await this.connection.agent.request(
      methods.agent.session.new,
      {
        cwd: options.cwd,
        mcpServers: options.mcpServers.map(toAcpMcpServer),
      },
    );
    this.agentSessionId = session.sessionId;
    return session.sessionId;
  }

  /** One turn. Resolves with the stop reason once the agent is done. */
  async prompt(text: string): Promise<AgentStopReason> {
    const sessionId = this.requireSession();
    const response = await this.connection.agent.request(
      methods.agent.session.prompt,
      { sessionId, prompt: [{ type: "text", text }] },
    );
    return response.stopReason;
  }

  /**
   * Answer a pending permission request. False when there is no such request
   * or the option is not one the agent offered.
   */
  respondToPermission(requestId: string, outcome: AgentApprovalOutcome): boolean {
    const entry = this.pending.get(requestId);
    if (!entry) return false;
    if (outcome.outcome === "selected" && !entry.optionIds.has(outcome.optionId)) {
      return false;
    }
    this.settle(requestId, outcome);
    return true;
  }

  /**
   * Cancel the turn in flight. ACP requires the client to answer every
   * pending permission request with `cancelled` once it has cancelled.
   */
  async cancel(): Promise<void> {
    if (!this.agentSessionId) return;
    await this.connection.agent.notify(methods.agent.session.cancel, {
      sessionId: this.agentSessionId,
    });
    this.cancelPending();
  }

  close(): void {
    this.cancelPending();
    this.connection.close();
  }

  private requireSession(): string {
    if (!this.agentSessionId) {
      throw new Error("The agent session has not been started.");
    }
    return this.agentSessionId;
  }

  private awaitPermission(
    params: RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<RequestPermissionResponse> {
    const requestId = this.newRequestId();
    const response = new Promise<RequestPermissionResponse>((resolve) => {
      this.pending.set(requestId, {
        optionIds: new Set(params.options.map((option) => option.optionId)),
        resolve,
      });
    });
    this.onEvent(normalizePermissionRequest(requestId, params));
    signal.addEventListener(
      "abort",
      () => this.settle(requestId, { outcome: "cancelled" }),
      { once: true },
    );
    return response;
  }

  private settle(requestId: string, outcome: AgentApprovalOutcome): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    this.pending.delete(requestId);
    this.onEvent({ type: "permission_resolved", requestId, outcome });
    entry.resolve({ outcome });
  }

  private cancelPending(): void {
    for (const requestId of [...this.pending.keys()]) {
      this.settle(requestId, { outcome: "cancelled" });
    }
  }
}
