/**
 * `--local <name>=<target>` (EFTW-139): run one of a suite's servers from
 * this machine for one command. Each entry opens the member's own local
 * server for that name (a server only their runs reach, whose tunnel key
 * MCPJam derives and never stores), starts the bridge and relay connection
 * `mcpjam cloud tunnel` uses, and closes them when the command ends or on
 * Ctrl-C. No saved server changes.
 */
import http from "node:http";
import https from "node:https";
import {
  isPlatformApiError,
  projectResolutionError,
  resolveProject,
  type PlatformApiClient,
  type PlatformLocalServer,
} from "@mcpjam/sdk/platform";
import { cliError, usageError } from "./output.js";
import { buildCloudClientContext, type PlatformOptions } from "./platform-command.js";
import { toCliError } from "./platform-client.js";
import { exitInterrupted } from "./telemetry.js";
import { withEphemeralManager } from "./ephemeral.js";
import { startLocalBridge, tunnelPathPrefix } from "./tunnel/local-bridge.js";
import { RelayConnection } from "./tunnel/relay-client.js";
import { TunnelSession } from "./tunnel/tunnel-session.js";

export type LocalServerSpec = {
  name: string;
  target:
    | { kind: "http"; url: string }
    | { kind: "stdio"; command: string; args: string[] };
};

export type LocalServerBinding = { name: string; serverId: string };

export interface LocalRun {
  projectId: string;
  bindings: LocalServerBinding[];
  /** A server's tools, read through its bridge as MCPJam will read them. */
  toolNames(name: string): Promise<Set<string>>;
  close(): Promise<void>;
}

type LocalGrant = { grant: PlatformLocalServer };

type RequestStats = { requests: number; waited: number; longestWaitMs: number };

const MAX_LOCAL_SERVERS = 20;
const TARGET_CHECK_TIMEOUT_MS = 5_000;
const openRuns = new Set<LocalRun>();

/**
 * Splits a command line into argv without a shell: spaces separate words,
 * quotes group them, and nothing else is special (no pipes, variables or
 * escapes), so a Windows path keeps its backslashes.
 */
export function splitCommandLine(line: string): string[] {
  const argv: string[] = [];
  let word = "";
  let inWord = false;
  let quote: string | null = null;
  for (const char of line) {
    if (quote) {
      if (char === quote) quote = null;
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      inWord = true;
    } else if (/\s/.test(char)) {
      if (inWord) argv.push(word);
      word = "";
      inWord = false;
    } else {
      word += char;
      inWord = true;
    }
  }
  if (quote) {
    throw usageError(`A quote in "${line}" isn't closed. Close it and try again.`);
  }
  if (inWord) argv.push(word);
  return argv;
}

/** `--local` values, checked before anything reaches the network. */
export function parseLocalServerFlags(
  values: readonly string[] | undefined,
): LocalServerSpec[] {
  const specs: LocalServerSpec[] = [];
  for (const value of values ?? []) {
    const separator = value.indexOf("=");
    const name = separator > 0 ? value.slice(0, separator).trim() : "";
    const target = separator > 0 ? value.slice(separator + 1).trim() : "";
    if (!name || !target) {
      throw usageError(
        `Use --local <name>=<url-or-command>, like --local echo=http://localhost:9090/mcp. "${value}" has no name or no target.`,
      );
    }
    if (specs.some((spec) => spec.name.toLowerCase() === name.toLowerCase())) {
      throw usageError(`--local names "${name}" twice. Give each server one --local.`);
    }
    if (/^https?:\/\//i.test(target)) {
      try {
        new URL(target);
      } catch {
        throw usageError(`"${target}" isn't a valid URL. Give "${name}" a URL like http://localhost:9090/mcp, or a command.`);
      }
      specs.push({ name, target: { kind: "http", url: target } });
      continue;
    }
    const [command, ...args] = splitCommandLine(target);
    if (!command) {
      throw usageError(`Give "${name}" a URL or a command to run.`);
    }
    specs.push({ name, target: { kind: "stdio", command, args } });
  }
  if (specs.length > MAX_LOCAL_SERVERS) {
    throw usageError(`--local takes at most ${MAX_LOCAL_SERVERS} servers.`);
  }
  return specs;
}

/**
 * Any HTTP answer will do: a server that refuses this request is still
 * running. Sent the way the bridge sends, never through a proxy.
 */
function checkHttpTarget(name: string, url: string): Promise<void> {
  const target = new URL(url);
  const request = target.protocol === "https:" ? https.request : http.request;
  const body = JSON.stringify({ jsonrpc: "2.0", id: "mcpjam-local-check", method: "ping" });
  return new Promise((resolve, reject) => {
    const req = request(
      target,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        timeout: TARGET_CHECK_TIMEOUT_MS,
      },
      (res) => {
        res.destroy();
        resolve();
      },
    );
    req.on("timeout", () => req.destroy(new Error("no answer in 5 s")));
    req.on("error", (error: NodeJS.ErrnoException) => {
      reject(
        cliError(
          "LOCAL_SERVER_UNREACHABLE",
          `Nothing answered at ${url} for "${name}" (${error.code ?? error.message}). Start your server, then run this again.`,
        ),
      );
    });
    req.end(body);
  });
}

/** The command's own environment, as a shell would pass it. */
function inheritedEnv(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

function summaryLine(name: string, stats: RequestStats): string {
  if (stats.requests === 0) return `Closed "${name}": no requests reached it.`;
  const count = `${stats.requests} request${stats.requests === 1 ? "" : "s"}`;
  if (stats.waited === 0) return `Closed "${name}": ${count} reached it.`;
  const longest = (stats.longestWaitMs / 1000).toFixed(1);
  return `Closed "${name}": ${count} reached it. ${stats.waited} waited for a free slot on its tunnel, up to ${longest} s, which slowed the run.`;
}

function publicHost(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

function startFailure(spec: LocalServerSpec, error: unknown): Error {
  if (spec.target.kind === "stdio" && !isPlatformApiError(error)) {
    const detail = error instanceof Error ? error.message : String(error);
    return cliError(
      "LOCAL_SERVER_UNREACHABLE",
      `"${spec.name}" didn't start: ${detail}. Check that \`${spec.target.command}\` runs on this machine, then run this again.`,
    );
  }
  return toCliError(error);
}

/**
 * Opens every `--local` server for one command and keeps them open until
 * `close()`, the command's end (see {@link closesLocalRuns}) or Ctrl-C.
 */
export async function openLocalRun(
  args: (
    | { client: PlatformApiClient }
    /** The command's own credentials; the run outlives a request's deadline. */
    | { platform: PlatformOptions }
  ) & {
    /** A project id or name; the CLI's default project when absent. */
    projectSelector?: string;
    specs: readonly LocalServerSpec[];
    timeoutMs: number;
    quiet?: boolean;
    /** The command to run again after a takeover, for its message. */
    command: string;
  },
): Promise<LocalRun> {
  const log = (line: string) => {
    if (!args.quiet) process.stderr.write(`${line}\n`);
  };
  for (const spec of args.specs) {
    if (spec.target.kind === "http") await checkHttpTarget(spec.name, spec.target.url);
  }
  let client: PlatformApiClient;
  try {
    client =
      "client" in args
        ? args.client
        : buildCloudClientContext(args.platform, args.timeoutMs).client;
  } catch (error) {
    throw toCliError(error);
  }
  const page = await client.listProjects({}).catch((error: unknown) => {
    throw toCliError(error);
  });
  const resolution = resolveProject(page.items, args.projectSelector);
  if (!resolution.ok) throw projectResolutionError(resolution.message);
  const projectId = resolution.project.id;

  const opened: Array<{
    spec: LocalServerSpec;
    session: TunnelSession<LocalGrant>;
    stats: RequestStats;
  }> = [];
  const bridgeUrls = new Map<string, string>();
  let closing: Promise<void> | undefined;
  let interrupts = 0;
  const onSignal = () => {
    interrupts += 1;
    if (interrupts > 1) {
      void exitInterrupted();
      return;
    }
    log("Closing your local servers... (Ctrl-C again to force quit)");
    void run.close().finally(() => exitInterrupted());
  };
  const run: LocalRun = {
    projectId,
    bindings: [],
    toolNames: async (name) => {
      const url = bridgeUrls.get(name.toLowerCase());
      if (!url) return new Set();
      return withEphemeralManager(
        { url, timeout: args.timeoutMs },
        async (manager, serverId) => {
          const names = new Set<string>();
          let cursor: string | undefined;
          for (let page = 0; page < 20; page += 1) {
            const result = await manager.listTools(
              serverId,
              cursor !== undefined ? { cursor } : undefined,
            );
            for (const tool of result.tools ?? []) names.add(tool.name);
            cursor = typeof result.nextCursor === "string" ? result.nextCursor : undefined;
            if (cursor === undefined) break;
          }
          return names;
        },
        { timeout: args.timeoutMs },
      );
    },
    close: () =>
      (closing ??= (async () => {
        process.removeListener("SIGINT", onSignal);
        process.removeListener("SIGTERM", onSignal);
        openRuns.delete(run);
        await Promise.all(opened.map((entry) => entry.session.stop()));
        for (const entry of opened) log(summaryLine(entry.spec.name, entry.stats));
      })()),
  };
  // Attached before the first grant: an interrupt mid-startup still closes
  // whatever was already opened.
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  openRuns.add(run);

  try {
    for (const spec of args.specs) {
      const stats: RequestStats = { requests: 0, waited: 0, longestWaitMs: 0 };
      const target = spec.target;
      const session = new TunnelSession<LocalGrant>({
        command: args.command,
        createGrant: async (signal) => ({
          grant: await client.openLocalServer(
            { projectId, name: spec.name, kind: target.kind === "http" ? "url" : "stdio" },
            { signal },
          ),
        }),
        closeGrant: async (result, signal) => {
          await client.closeLocalServer(
            { projectId, serverId: result.grant.serverId },
            { signal },
          );
        },
        startBridge: async (serverId) => {
          const bridge = await startLocalBridge({
            serverId,
            target:
              target.kind === "http"
                ? target
                : {
                    kind: "stdio",
                    config: {
                      command: target.command,
                      args: target.args,
                      env: inheritedEnv(),
                      stderr: "pipe",
                      timeout: args.timeoutMs,
                    },
                  },
            timeoutMs: args.timeoutMs,
          });
          bridgeUrls.set(spec.name.toLowerCase(), `${bridge.localAddr}${tunnelPathPrefix(serverId)}`);
          return bridge;
        },
        connectRelay: ({ grant, localAddr, onPermanentFailure }) =>
          new RelayConnection({
            serverId: grant.serverId,
            slug: grant.slug,
            relayWsUrl: grant.relayWsUrl,
            connectToken: grant.connectToken,
            localAddr,
            publicHost: publicHost(grant.url),
            logger: { info: () => {}, warn: (line) => log(`"${spec.name}": ${line}`) },
            onPermanentFailure,
            onRequest: ({ waitedMs }) => {
              stats.requests += 1;
              if (waitedMs > 0) {
                stats.waited += 1;
                stats.longestWaitMs = Math.max(stats.longestWaitMs, waitedMs);
              }
            },
          }),
        // The session's own lines ("Tunnel grant revoked.") would repeat
        // once per server; the summary at close says what matters.
        log: () => {},
      });
      opened.push({ spec, session, stats });
      let result: LocalGrant;
      try {
        result = await session.start();
      } catch (error) {
        // start() already closed what it opened.
        opened.pop();
        throw startFailure(spec, error);
      }
      run.bindings.push({ name: spec.name, serverId: result.grant.serverId });
      void session.waitUntilClosed().then((outcome) => {
        if (outcome.exitCode !== 0 && !closing) {
          log(`"${spec.name}" stopped: ${outcome.reason ?? "its tunnel closed"}. This run can't reach it any more.`);
        }
      });
      log(`Opened "${spec.name}" from this machine. It stays open until this command ends.`);
    }
  } catch (error) {
    await run.close();
    throw error;
  }
  return run;
}

/**
 * Wraps a command's action so every local run it opened closes when the
 * action ends, whichever way it ends.
 */
export function closesLocalRuns<A extends unknown[]>(
  action: (...args: A) => Promise<void>,
): (...args: A) => Promise<void> {
  return async (...args) => {
    try {
      await action(...args);
    } finally {
      await Promise.all([...openRuns].map((run) => run.close()));
    }
  };
}
