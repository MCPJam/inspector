/**
 * `AgentConnection`: the one interface the session manager talks to.
 *
 * The production factory composes the CLI supervisor (an OS process with
 * stdio pipes) and the ACP client (JSON-RPC over those pipes) behind it, so
 * the session manager never sees a process, a pipe or an ACP message.
 */
import { ndJsonStream } from "@agentclientprotocol/sdk";
import type {
  AgentCliId,
  AgentMcpServer,
} from "../../../shared/agent-session-protocol.js";
import type {
  AgentApprovalOutcome,
  AgentStopReason,
  AgentTraceEventBody,
} from "../../../shared/agent-session-trace.js";
import { logger } from "../logger.js";
import { AcpClient } from "./acp-client.js";
import type { ResolvedAgentCli } from "./agent-registry.js";
import type {
  AgentCliLaunchRequest,
  AgentCliProcess,
} from "./cli-supervisor.js";

export interface AgentConnection {
  /** Start the agent and open its ACP session. Rejects if it cannot. */
  start(options: { mcpServers: readonly AgentMcpServer[] }): Promise<void>;
  /** One turn; resolves with the stop reason. */
  prompt(text: string): Promise<AgentStopReason>;
  /** False when the request is unknown or the option was not offered. */
  respondToPermission(requestId: string, outcome: AgentApprovalOutcome): boolean;
  /** Cancel the turn in flight; the session stays open. */
  cancel(): Promise<void>;
  /** End the session and stop everything it started. Idempotent. */
  close(): Promise<void>;
}

export interface AgentConnectionRequest {
  sessionId: string;
  cli: AgentCliId;
  cwd: string;
  /** Normalized events, in order. */
  onEvent: (event: AgentTraceEventBody) => void;
  /** The agent went away without `close()`: it crashed or exited. */
  onExit: (info: { message: string }) => void;
}

export type AgentConnectionFactory = (
  request: AgentConnectionRequest,
) => AgentConnection;

export class AgentUnavailableError extends Error {}

export interface ProcessAgentConnectionDeps {
  /** `AgentCliSupervisor.launch`, bound. */
  launch: (request: AgentCliLaunchRequest) => Promise<AgentCliProcess>;
  resolveCli: (id: AgentCliId) => ResolvedAgentCli | null;
  env: () => Record<string, string>;
}

function describeExit(
  exit: Awaited<AgentCliProcess["exited"]>,
  stderrTail: string,
): string {
  const how =
    exit.signal !== null
      ? `was killed by ${exit.signal}`
      : `exited with code ${exit.exitCode ?? "unknown"}`;
  const said = stderrTail.trim().slice(-500);
  return said ? `The agent ${how}: ${said}` : `The agent ${how}.`;
}

/** A user-installed CLI, run by the supervisor, spoken to over ACP. */
export function createProcessAgentConnectionFactory(
  deps: ProcessAgentConnectionDeps,
): AgentConnectionFactory {
  return (request) => {
    let proc: AgentCliProcess | null = null;
    let acp: AcpClient | null = null;
    let closing = false;

    const close = async (): Promise<void> => {
      closing = true;
      acp?.close();
      if (proc) await proc.stop();
    };

    return {
      async start({ mcpServers }) {
        const resolved = deps.resolveCli(request.cli);
        if (!resolved) {
          throw new AgentUnavailableError(
            `${request.cli} is not installed on this machine.`,
          );
        }
        const launched = await deps.launch({
          sessionId: request.sessionId,
          executable: resolved.executable,
          args: resolved.definition.args,
          cwd: request.cwd,
          env: deps.env(),
        });
        proc = launched;
        acp = new AcpClient({
          stream: ndJsonStream(launched.stdin, launched.stdout),
          onEvent: request.onEvent,
        });
        void launched.exited.then((exit) => {
          if (closing) return;
          closing = true;
          acp?.close();
          request.onExit({
            message: describeExit(exit, launched.stderrTail()),
          });
        });
        try {
          await acp.start({ cwd: request.cwd, mcpServers });
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          logger.warn("[agent-sessions] agent failed to start", {
            sessionId: request.sessionId,
            cli: request.cli,
            error: reason,
          });
          await close();
          const said = launched.stderrTail().trim().slice(-500);
          throw new Error(said ? `${reason} (${said})` : reason);
        }
      },
      async prompt(text) {
        if (!acp) throw new Error("The agent has not been started.");
        return acp.prompt(text);
      },
      respondToPermission(requestId, outcome) {
        return acp?.respondToPermission(requestId, outcome) ?? false;
      },
      async cancel() {
        await acp?.cancel();
      },
      close,
    };
  };
}
