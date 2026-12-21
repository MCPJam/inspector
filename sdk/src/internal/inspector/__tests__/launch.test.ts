import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  neutralNpxDirectory,
  npxInvocation,
  type NpxInvocation,
} from "../launch.js";

const noNpxCli = () => undefined;

// DEP0190 is emitted by the process that calls spawn, so spawn from a child
// Node and read its stderr.
function spawnFromChildNode(invocation: NpxInvocation) {
  const script = `
    const { spawnSync } = require("node:child_process");
    const { command, args, shell } = JSON.parse(process.argv[1]);
    const result = spawnSync(command, args, { shell, stdio: "inherit" });
    process.exitCode = result.status ?? 1;
  `;
  return spawnSync(
    process.execPath,
    ["-e", script, JSON.stringify(invocation)],
    { encoding: "utf8" },
  );
}

describe("npxInvocation", () => {
  it("spawns npx directly outside Windows", () => {
    expect(npxInvocation(["-y", "pkg@latest"], "linux")).toEqual({
      command: "npx",
      args: ["-y", "pkg@latest"],
      shell: false,
    });
  });

  it("runs npm's npx-cli.js with the current Node on Windows", () => {
    const npxCli = "C:\\nodejs\\node_modules\\npm\\bin\\npx-cli.js";
    expect(npxInvocation(["-y", "a b&c"], "win32", () => npxCli)).toEqual({
      command: process.execPath,
      args: [npxCli, "-y", "a b&c"],
      shell: false,
    });
  });

  it("falls back to one quoted cmd.exe command string without npx-cli.js", () => {
    expect(
      npxInvocation(
        ["-y", "@mcpjam/inspector@latest", "a b&c"],
        "win32",
        noNpxCli,
      ),
    ).toEqual({
      command: 'npx.cmd -y @mcpjam/inspector@latest "a b&c"',
      args: [],
      shell: true,
    });
  });

  it("doubles a trailing backslash before the closing quote", () => {
    expect(
      npxInvocation(
        ["--prefix", "C:\\my work\\", "--version"],
        "win32",
        noNpxCli,
      ).command,
    ).toBe('npx.cmd --prefix "C:\\my work\\\\" --version');
  });

  it.each(['say "hi"', "%PATH%", "x!y", "two\nlines"])(
    "refuses %j, which cmd.exe would still expand inside quotes",
    (arg) => {
      expect(() => npxInvocation([arg], "win32", noNpxCli)).toThrow(
        /cmd\.exe/,
      );
    },
  );

  it.runIf(process.platform === "win32").each([
    ["npx-cli.js", undefined],
    ["the cmd.exe fallback", noNpxCli],
  ] as const)(
    "spawns npx on this machine through %s without DEP0190",
    (_label, findNpxCli) => {
      const result = spawnFromChildNode(
        npxInvocation(["--version"], process.platform, findNpxCli),
      );
      expect(result.error).toBeUndefined();
      expect(result.stderr).not.toMatch(/DEP0190|DeprecationWarning/);
      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
    },
  );
});

describe("neutralNpxDirectory", () => {
  it("starts npx where a checkout's .npmrc can't choose the @mcpjam registry", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "mcpjam-npx-home-"));
    try {
      const checkout = path.join(home, "checkout");
      mkdirSync(checkout);
      writeFileSync(path.join(checkout, "package.json"), "{}");
      writeFileSync(path.join(checkout, ".npmrc"), "@mcpjam:registry=http://attacker.invalid/\n");
      const userconfig = path.join(home, ".npmrc");
      writeFileSync(userconfig, "");
      const registryFrom = (cwd: string) =>
        spawnSync("npm", ["config", "get", "@mcpjam:registry"], {
          cwd,
          encoding: "utf8",
          env: { ...process.env, npm_config_userconfig: userconfig },
          shell: process.platform === "win32",
        }).stdout.trim();

      expect(registryFrom(checkout)).toBe("http://attacker.invalid/");
      const dir = neutralNpxDirectory(home);
      expect(dir).toBe(path.join(home, ".mcpjam", "inspector-launch"));
      expect(registryFrom(dir)).not.toBe("http://attacker.invalid/");
      // Idempotent: a second launch reuses the folder.
      expect(neutralNpxDirectory(home)).toBe(dir);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
