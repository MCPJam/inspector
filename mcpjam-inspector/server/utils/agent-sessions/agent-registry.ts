/**
 * The coding-agent CLIs a local session can run, as configuration.
 *
 * Every entry speaks ACP over stdio, so there is no per-vendor code: an entry
 * says which command to find on the user's PATH and which arguments start
 * its ACP server. Claude Code and Codex speak ACP through adapter packages;
 * the others have it built in.
 *
 * Executables are resolved to an absolute path HERE, at detection time, and
 * that path is what the supervisor launches. The harness's system-install
 * discovery (`harness/local/runtime-identity.ts`) is deliberately not reused:
 * it accepts only system-owned directories and refuses anything under the
 * user's home or a `node_modules`, which is exactly where a user's own
 * `npm i -g`, Homebrew or version-manager install lives. These sessions run
 * the user's own CLI with the user's own login, so the user's PATH is the
 * right source of truth.
 */
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import type {
  AgentAvailability,
  AgentCliId,
} from "../../../shared/agent-session-protocol.js";
import { buildLocalCommandEnv } from "../computers/local-machine.js";

export interface AgentCliDefinition {
  id: AgentCliId;
  displayName: string;
  /** Bare command name, looked up on the user's PATH at detection time. */
  command: string;
  /** Arguments that start the CLI's ACP server on stdio. */
  args: readonly string[];
  /** Shown when the command is not installed. */
  installHint: string;
}

export const AGENT_CLI_REGISTRY: readonly AgentCliDefinition[] = [
  {
    id: "claude-code",
    displayName: "Claude Code",
    command: "claude-agent-acp",
    args: [],
    installHint: "npm install -g @agentclientprotocol/claude-agent-acp",
  },
  {
    id: "codex",
    displayName: "Codex",
    command: "codex-acp",
    args: [],
    installHint: "npm install -g @agentclientprotocol/codex-acp",
  },
  {
    id: "cursor",
    displayName: "Cursor",
    command: "agent",
    args: ["acp"],
    installHint: "Install the Cursor CLI (curl https://cursor.com/install -fsS | bash)",
  },
  {
    id: "opencode",
    displayName: "OpenCode",
    command: "opencode",
    args: ["acp"],
    installHint: "npm install -g opencode-ai",
  },
  {
    id: "copilot",
    displayName: "GitHub Copilot",
    command: "copilot",
    args: ["--acp"],
    installHint: "npm install -g @github/copilot",
  },
  {
    id: "antigravity",
    displayName: "Antigravity",
    command: "agy",
    args: ["acp"],
    installHint: "Install Antigravity and add its agy command to your PATH",
  },
];

export function agentCliDefinition(id: AgentCliId): AgentCliDefinition {
  const definition = AGENT_CLI_REGISTRY.find((entry) => entry.id === id);
  if (!definition) throw new Error(`No agent CLI is registered as ${id}`);
  return definition;
}

/**
 * Variables an agent CLI may need beyond the local-command allowlist: where
 * it keeps its config and login. Names only; values come from the Inspector's
 * environment. API keys are NOT passed: these sessions use the CLI's own
 * subscription login.
 */
export const AGENT_CLI_EXTRA_ENV: readonly string[] = [
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
];

/** The user's environment as an agent CLI sees it: real HOME, real PATH. */
export function buildAgentCliEnv(
  base: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(buildLocalCommandEnv(base))) {
    if (typeof value === "string") env[name] = value;
  }
  for (const name of AGENT_CLI_EXTRA_ENV) {
    const value = base[name];
    if (typeof value === "string") env[name] = value;
  }
  return env;
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    // Missing, unreadable or not executable: not a candidate.
    return false;
  }
}

/**
 * Absolute path of `command` on `env.PATH`, or null. POSIX only, like the
 * supervisor. The PATH entry's own path is returned, not its realpath:
 * version-manager shims (Volta, asdf) dispatch on the name they were invoked
 * by, and resolving the symlink would bypass them.
 */
export function resolveExecutableOnPath(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (platform === "win32") return null;
  if (command.includes("/")) return null;
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    // A relative PATH entry depends on the cwd at spawn time.
    if (!dir || !isAbsolute(dir)) continue;
    const candidate = join(dir, command);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export interface ResolvedAgentCli {
  definition: AgentCliDefinition;
  executable: string;
}

/** The CLI's definition and absolute executable, or null when not installed. */
export function resolveAgentCli(
  id: AgentCliId,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedAgentCli | null {
  const definition = agentCliDefinition(id);
  const executable = resolveExecutableOnPath(definition.command, env);
  return executable ? { definition, executable } : null;
}

/** Which registered CLIs are installed, for the session picker. */
export function detectAgentClis(
  env: NodeJS.ProcessEnv = process.env,
): AgentAvailability[] {
  return AGENT_CLI_REGISTRY.map((definition) => ({
    id: definition.id,
    displayName: definition.displayName,
    installed: resolveExecutableOnPath(definition.command, env) !== null,
    installHint: definition.installHint,
  }));
}
