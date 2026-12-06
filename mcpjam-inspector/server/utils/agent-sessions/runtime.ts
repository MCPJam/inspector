/**
 * The process-wide wiring for local agent sessions: one store, one CLI
 * supervisor, one session manager. Built on first use, so an Inspector that
 * never opens an agent session never opens the database or the module that
 * loads `node:sqlite`.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { logger } from "../logger.js";
import { createProcessAgentConnectionFactory } from "./agent-connection.js";
import { buildAgentCliEnv, resolveAgentCli } from "./agent-registry.js";
import { AgentCliSupervisor } from "./cli-supervisor.js";
import { AgentSessionManager } from "./session-manager.js";
import { AgentSessionStore } from "./store.js";

export interface AgentSessionRuntime {
  manager: AgentSessionManager;
  /** Stop every session and process, then close the store. */
  shutdown: () => Promise<void>;
}

export function agentSessionsDatabasePath(): string {
  return join(homedir(), ".mcpjam", "agent-sessions", "sessions.sqlite");
}

export async function createAgentSessionRuntime(
  databasePath: string = agentSessionsDatabasePath(),
): Promise<AgentSessionRuntime> {
  const store = await AgentSessionStore.open(databasePath);
  const supervisor = new AgentCliSupervisor();
  const manager = new AgentSessionManager({
    store,
    connect: createProcessAgentConnectionFactory({
      launch: (request) => supervisor.launch(request),
      resolveCli: (id) => resolveAgentCli(id),
      env: () => buildAgentCliEnv(),
    }),
  });
  return {
    manager,
    shutdown: async () => {
      await manager.shutdown();
      await supervisor.stopAll();
      store.close();
    },
  };
}

let runtime: Promise<AgentSessionRuntime> | null = null;

/** The shared runtime. A failed start is not cached, so it can be retried. */
export function getAgentSessionRuntime(): Promise<AgentSessionRuntime> {
  if (!runtime) {
    const starting = createAgentSessionRuntime();
    runtime = starting;
    starting.catch((error: unknown) => {
      logger.warn("[agent-sessions] runtime unavailable", {
        error: error instanceof Error ? error.message : String(error),
      });
      if (runtime === starting) runtime = null;
    });
  }
  return runtime;
}

/** Stop the shared runtime, if one was ever started. */
export async function shutdownAgentSessionRuntime(): Promise<void> {
  const current = runtime;
  runtime = null;
  if (!current) return;
  const started = await current.catch((error: unknown) => {
    logger.debug("[agent-sessions] runtime never started; nothing to stop", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  });
  await started?.shutdown();
}
