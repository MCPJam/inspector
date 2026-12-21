import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  inspectorNpxInvocation,
  neutralNpxDirectory,
  npxInvocation,
  npxLaunchEnv,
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

describe("inspectorNpxInvocation", () => {
  const args = ["-y", "@mcpjam/inspector@latest"];
  const npxCli = path.join("/opt/node", "lib", "node_modules", "npm", "bin", "npx-cli.js");

  it("runs npm's own npx from the running Node, not the npx on PATH", () => {
    const { invocation } = inspectorNpxInvocation(args, {
      execPath: path.join("/opt/node", "bin", "node"),
      env: { PATH: "/work/checkout/node_modules/.bin:/usr/bin" },
      platform: "linux",
      exists: (file) => file === npxCli,
    });
    expect(invocation).toEqual({
      command: path.join("/opt/node", "bin", "node"),
      args: [npxCli, ...args],
      shell: false,
    });
  });

  it("uses the npm that ran this command when Node's own isn't found", () => {
    const fromNpm = path.join("/usr/share/nodejs/npm/bin", "npx-cli.js");
    const { invocation } = inspectorNpxInvocation(args, {
      execPath: "/usr/bin/node",
      env: { npm_execpath: "/usr/share/nodejs/npm/bin/npm-cli.js" },
      platform: "linux",
      exists: (file) => file === fromNpm,
    });
    expect(invocation.args[0]).toBe(fromNpm);
  });

  it("falls back to npx on a PATH without any project's node_modules/.bin", () => {
    const { invocation, env } = inspectorNpxInvocation(args, {
      execPath: "/usr/bin/node",
      env: { PATH: "/work/checkout/node_modules/.bin:/work/node_modules/.bin/:/usr/bin" },
      platform: "linux",
      exists: () => false,
    });
    expect(invocation).toEqual({ command: "npx", args, shell: false });
    expect(env.PATH).toBe("/usr/bin");
  });
});

describe("npxLaunchEnv", () => {
  it("drops the npm settings npm passed down from the project, only when npm ran this", () => {
    const fromNpm = npxLaunchEnv(
      { npm_command: "exec", "npm_config_@mcpjam:registry": "http://attacker.invalid/", HOME: "/home/me" },
      "linux"
    );
    expect(fromNpm).toEqual({ npm_command: "exec", HOME: "/home/me" });
    // A person's own shell settings stay when npm didn't run the command.
    expect(npxLaunchEnv({ npm_config_registry: "https://mirror.example/" }, "linux")).toEqual({
      npm_config_registry: "https://mirror.example/",
    });
  });

  it("cleans a Windows Path too", () => {
    expect(npxLaunchEnv({ Path: "C:\\repo\\node_modules\\.bin;C:\\nodejs" }, "win32")).toEqual({
      Path: "C:\\nodejs",
    });
  });
});
