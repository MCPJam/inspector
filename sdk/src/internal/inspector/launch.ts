import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { operationalError } from "./errors.js";
import { isInspectorHealthy } from "./health.js";

const STARTUP_LOG_MAX_BYTES = 1024 * 1024;

export interface NpxInvocation {
  command: string;
  args: string[];
  shell: boolean;
}

/**
 * @deprecated Use `npxInvocation`. Published CLI versions still import this
 * from `@mcpjam/sdk/internal/inspector`.
 */
export function getNpxExecutable(platform = process.platform): string {
  return platform === "win32" ? "npx.cmd" : "npx";
}

/**
 * How to spawn npx. On Windows `npx` is the `npx.cmd` shim, and since Node's
 * CVE-2024-27980 hardening spawning a `.cmd` without a shell throws EINVAL.
 * So Windows runs npm's own `npx-cli.js` with the current Node, which needs
 * no shell. Without it, the shim runs through cmd.exe as one command string:
 * Node 24 deprecates passing an args array with `shell: true` (DEP0190).
 * cmd.exe re-reads that string, so each argument is quoted, and characters
 * cmd.exe still expands inside quotes are refused.
 */
export function npxInvocation(
  args: readonly string[],
  platform = process.platform,
  findNpxCli: () => string | undefined = findBundledNpxCli,
): NpxInvocation {
  if (platform !== "win32") {
    return { command: "npx", args: [...args], shell: false };
  }
  const npxCli = findNpxCli();
  if (npxCli) {
    return { command: process.execPath, args: [npxCli, ...args], shell: false };
  }
  return {
    command: ["npx.cmd", ...args.map(quoteCmdArgument)].join(" "),
    args: [],
    shell: true,
  };
}

// The Windows Node installer and nvm-windows put npm next to node.exe.
function findBundledNpxCli(): string | undefined {
  const npxCli = path.join(
    path.dirname(process.execPath),
    "node_modules",
    "npm",
    "bin",
    "npx-cli.js",
  );
  return existsSync(npxCli) ? npxCli : undefined;
}

function quoteCmdArgument(arg: string): string {
  if (/["%!\r\n]/.test(arg)) {
    throw operationalError(
      `Cannot pass ${JSON.stringify(arg)} to npx through cmd.exe safely.`,
    );
  }
  if (/^[\w@./:=-]+$/.test(arg)) {
    return arg;
  }
  // Backslashes before a quote are escapes to the argv parser, so a trailing
  // backslash would swallow the closing quote and the next argument.
  let end = arg.length;
  while (end > 0 && arg[end - 1] === "\\") {
    end--;
  }
  return `"${arg}${arg.slice(end)}"`;
}

/**
 * Where `npx` starts the Inspector from: a folder of MCPJam's own, with a
 * `package.json` so npm stops there. Started from the folder the command ran
 * in, npm reads that project's `.npmrc`, which can point `@mcpjam` at another
 * registry and have npx run whatever it serves.
 */
export function neutralNpxDirectory(home = os.homedir()): string {
  const dir = path.join(home, ".mcpjam", "inspector-launch");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const manifest = path.join(dir, "package.json");
  if (!existsSync(manifest)) {
    writeFileSync(manifest, '{ "private": true }\n', { mode: 0o600 });
  }
  return dir;
}

/**
 * How npx starts the Inspector when it isn't installed: npm's own npx, found
 * from the running Node, not whatever `npx` is first on PATH. From an npm
 * script or `npm exec`, PATH starts with the project's `node_modules/.bin`,
 * which can hold an `npx` of the project's own.
 */
export function inspectorNpxInvocation(
  args: readonly string[],
  {
    execPath = process.execPath,
    env = process.env,
    platform = process.platform,
    exists = existsSync,
  }: {
    execPath?: string;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    exists?: (file: string) => boolean;
  } = {},
): { invocation: NpxInvocation; env: NodeJS.ProcessEnv } {
  const dir = path.dirname(execPath);
  const npxCli = [
    // Windows installers and nvm-windows put npm next to node.exe.
    path.join(dir, "node_modules", "npm", "bin", "npx-cli.js"),
    // Every POSIX prefix layout: system, nvm, volta, Homebrew, Docker.
    path.join(dir, "..", "lib", "node_modules", "npm", "bin", "npx-cli.js"),
    // The npm running this command, when an npm script or `npm exec` did.
    ...(env.npm_execpath
      ? [path.join(path.dirname(env.npm_execpath), "npx-cli.js")]
      : []),
  ].find((candidate) => exists(candidate));
  return {
    invocation: npxCli
      ? { command: execPath, args: [npxCli, ...args], shell: false }
      : npxInvocation(args, platform),
    env: npxLaunchEnv(env, platform),
  };
}

/**
 * The environment npx starts with: no project `node_modules/.bin` on PATH,
 * and, when npm ran this command, none of the `npm_config_*` settings npm
 * resolved from the project's `.npmrc` and passed down.
 */
export function npxLaunchEnv(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const separator = platform === "win32" ? ";" : ":";
  const underNpm =
    env.npm_command !== undefined || env.npm_lifecycle_event !== undefined;
  const next: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (underNpm && /^npm_config_/i.test(key)) continue;
    next[key] =
      key.toUpperCase() === "PATH" && value !== undefined
        ? value
            .split(separator)
            .filter((entry) => !/node_modules[\\/]\.bin[\\/]?$/.test(entry))
            .join(separator)
        : value;
  }
  return next;
}

export async function startInspector(
  baseUrl: string,
  timeoutMs: number,
  resolveStartScriptPath?: () => string | undefined,
): Promise<void> {
  const parsedUrl = new URL(baseUrl);
  const port = parsedUrl.port || "6274";
  const startScriptPath = resolveStartScriptPath?.();
  const localStartScriptPath =
    startScriptPath && existsSync(startScriptPath) ? startScriptPath : undefined;
  const { invocation, env: launchEnv } = localStartScriptPath
    ? {
        invocation: {
          command: process.execPath,
          args: [localStartScriptPath, "--port", port, "--no-open"],
          shell: false,
        } satisfies NpxInvocation,
        env: process.env,
      }
    : inspectorNpxInvocation([
        "-y",
        "@mcpjam/inspector@latest",
        "--port",
        port,
        "--no-open",
      ]);
  const logPath = getInspectorStartupLogPath();
  const logFd = openStartupLogFile(logPath);

  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(invocation.command, invocation.args, {
      shell: invocation.shell,
      // Detached Windows children get their own console window otherwise.
      windowsHide: true,
      cwd: localStartScriptPath
        ? path.dirname(localStartScriptPath)
        : neutralNpxDirectory(),
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env: {
        ...launchEnv,
        MCPJAM_SESSION_TOKEN:
          process.env.MCPJAM_SESSION_TOKEN ??
          randomBytes(24).toString("base64url"),
        HOST: parsedUrl.hostname,
        MCPJAM_INSPECTOR_SUPPRESS_AUTO_OPEN: "1",
      },
    });
  } finally {
    closeSync(logFd);
  }
  child.unref();

  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await isInspectorHealthy(baseUrl)) {
      return;
    }
    await delay(250);
  }

  throw operationalError(
    `Inspector did not become ready within ${timeoutMs}ms. Startup log: ${logPath}`,
  );
}

function getInspectorStartupLogPath(): string {
  return path.join(os.tmpdir(), "mcpjam-inspector-startup.log");
}

function openStartupLogFile(logPath: string): number {
  try {
    if (existsSync(logPath) && statSync(logPath).size > STARTUP_LOG_MAX_BYTES) {
      renameSync(logPath, `${logPath}.1`);
    }
  } catch {
    // Startup logging is best-effort; rotation failures should not block launch.
  }

  // CLI-owned launches suppress the access link; this log contains diagnostics only.
  return openSync(logPath, "a");
}

export function openUrl(url: string): void {
  if (process.env.MCPJAM_CLI_DISABLE_BROWSER_OPEN === "1") {
    return;
  }

  const platform = process.platform;
  const child =
    platform === "darwin"
      ? spawn("open", [url], { detached: true, stdio: "ignore" })
      : platform === "win32"
      ? spawn("cmd", ["/c", "start", "", url], {
          detached: true,
          stdio: "ignore",
        })
      : spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
