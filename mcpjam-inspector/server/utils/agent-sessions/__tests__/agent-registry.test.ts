import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { AGENT_CLI_IDS } from "../../../../shared/agent-session-protocol.js";
import {
  AGENT_CLI_REGISTRY,
  buildAgentCliEnv,
  detectAgentClis,
  resolveAgentCli,
  resolveExecutableOnPath,
} from "../agent-registry.js";

let dir: string;

function install(binDir: string, name: string, mode = 0o755): string {
  mkdirSync(binDir, { recursive: true });
  const path = join(binDir, name);
  writeFileSync(path, "#!/bin/sh\nexit 0\n");
  chmodSync(path, mode);
  return path;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mcpjam-agent-registry-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("agent CLI registry", () => {
  it("has exactly one entry per protocol CLI id", () => {
    expect(AGENT_CLI_REGISTRY.map((entry) => entry.id).sort()).toEqual(
      [...AGENT_CLI_IDS].sort(),
    );
  });

  it("launches each CLI's ACP server with fixed arguments", () => {
    const byId = Object.fromEntries(
      AGENT_CLI_REGISTRY.map((entry) => [entry.id, [entry.command, ...entry.args]]),
    );
    expect(byId).toMatchObject({
      "claude-code": ["claude-agent-acp"],
      codex: ["codex-acp"],
      cursor: ["agent", "acp"],
      opencode: ["opencode", "acp"],
      copilot: ["copilot", "--acp"],
    });
  });
});

describe.skipIf(process.platform === "win32")("resolveExecutableOnPath", () => {
  it("returns the first executable match as an absolute path", () => {
    const first = install(join(dir, "a"), "codex-acp");
    install(join(dir, "b"), "codex-acp");
    const env = { PATH: [join(dir, "a"), join(dir, "b")].join(delimiter) };
    expect(resolveExecutableOnPath("codex-acp", env)).toBe(first);
  });

  it("skips non-executable files, directories and relative PATH entries", () => {
    install(join(dir, "noexec"), "opencode", 0o644);
    mkdirSync(join(dir, "dirs", "opencode"), { recursive: true });
    const env = {
      PATH: ["relative/bin", join(dir, "noexec"), join(dir, "dirs")].join(
        delimiter,
      ),
    };
    expect(resolveExecutableOnPath("opencode", env)).toBeNull();
  });

  it("refuses names with a path separator and Windows", () => {
    install(join(dir, "bin"), "agent");
    const env = { PATH: join(dir, "bin") };
    expect(resolveExecutableOnPath("../bin/agent", env)).toBeNull();
    expect(resolveExecutableOnPath("agent", env, "win32")).toBeNull();
  });

  it("detects which CLIs are installed and resolves one", () => {
    const path = install(join(dir, "bin"), "claude-agent-acp");
    const env = { PATH: join(dir, "bin") };
    const detected = detectAgentClis(env);
    expect(detected.find((agent) => agent.id === "claude-code")).toMatchObject(
      { installed: true, displayName: "Claude Code" },
    );
    expect(detected.find((agent) => agent.id === "codex")?.installed).toBe(
      false,
    );
    expect(resolveAgentCli("claude-code", env)?.executable).toBe(path);
    expect(resolveAgentCli("codex", env)).toBeNull();
  });
});

describe("buildAgentCliEnv", () => {
  it("passes the user's home, PATH and CLI config dirs but no secrets", () => {
    const env = buildAgentCliEnv({
      HOME: "/home/dev",
      PATH: "/usr/bin",
      CODEX_HOME: "/home/dev/.codex",
      XDG_CONFIG_HOME: "/home/dev/.config",
      ANTHROPIC_API_KEY: "sk-secret",
      CONVEX_DEPLOY_KEY: "secret",
    });
    expect(env).toEqual({
      HOME: "/home/dev",
      PATH: "/usr/bin",
      CODEX_HOME: "/home/dev/.codex",
      XDG_CONFIG_HOME: "/home/dev/.config",
    });
  });
});
