import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { logger } from "./logger.js";

/*
 * Installs Playwright's Chromium from inside the packaged desktop app.
 *
 * The npm Inspector runs `playwright install chromium` as a child process,
 * but the desktop app can't: its RunAsNode fuse is off (forge.config.ts), so
 * the Electron binary never acts as Node. Playwright's own install code runs
 * here in the main process instead. The one step it forks, the download
 * (`lib/entry/oopBrowserDownload.js`), runs in an Electron utility process,
 * which is a Node child that doesn't depend on the fuse. Playwright still
 * picks the build, the URL and the folder, unzips it and writes its marker.
 *
 * This depends on how Playwright forks its downloader, which isn't public
 * API. The packaged smoke check (`MCPJAM_PACKAGED_SMOKE=chromium`) catches a
 * Playwright upgrade that changes it.
 */

const require = createRequire(import.meta.url);

const OUTPUT_TAIL_CHARS = 4096;

const DOWNLOAD_ENTRY = `${sep}lib${sep}entry${sep}oopBrowserDownload.js`;

/**
 * Runs in the utility process. Playwright's download entry talks over
 * `process.send` and `process.on("message")`; a utility process talks over
 * `process.parentPort`. This maps one onto the other, then loads the entry.
 */
export const DOWNLOAD_SHIM_SOURCE = `"use strict";
const port = process.parentPort;
process.send = (message) => { port.postMessage(message); return true; };
port.on("message", (event) => process.emit("message", event.data));
require(process.argv[2]);
`;

/** The part of an Electron `UtilityProcess` this module uses. */
export interface UtilityChild {
  stdout?: NodeJS.ReadableStream | null;
  stderr?: NodeJS.ReadableStream | null;
  on(event: "spawn", listener: () => void): unknown;
  on(event: "exit", listener: (code: number) => void): unknown;
  on(event: "message", listener: (message: unknown) => void): unknown;
  postMessage(message: unknown): void;
  kill(): boolean;
}

export interface UtilityProcessApi {
  fork(
    modulePath: string,
    args?: string[],
    options?: { serviceName?: string; stdio?: "ignore" | "inherit" | "pipe" },
  ): UtilityChild;
}

type Listener = (...args: unknown[]) => void;

/**
 * What Playwright's `downloadBrowserWithProgressBarOutOfProcess` uses of a
 * forked child: `on("message" | "exit" | "error")` and `send`.
 */
export class UtilityForkAdapter {
  private readonly listeners = new Map<string, Listener[]>();
  private output = "";

  constructor(
    private readonly child: UtilityChild,
    private readonly onProgress: (done: number, total: number) => void,
  ) {
    child.on("message", (message) => {
      const { method, params } = (message ?? {}) as {
        method?: string;
        params?: { done?: number; total?: number };
      };
      if (method === "progress" && params?.total)
        this.onProgress(params.done ?? 0, params.total);
      this.emit("message", message);
    });
    // Playwright reports a failed download only as "code=1"; the reason is
    // what the download printed, so keep its tail and log it on failure.
    const keep = (chunk: Buffer | string) => {
      this.output = (this.output + String(chunk)).slice(-OUTPUT_TAIL_CHARS);
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.on("exit", (code) => {
      if (code !== 0 && this.output.trim())
        logger.warn(`[browser-rendering] Chromium download failed: ${this.output.trim()}`);
      this.emit("exit", code, null);
    });
  }

  /** What the download printed, most recent last. */
  get printed(): string {
    return this.output;
  }

  on(event: string, listener: Listener): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  send(message: unknown): boolean {
    try {
      this.child.postMessage(message);
      return true;
    } catch (error) {
      this.emit("error", error);
      return false;
    }
  }

  kill(): boolean {
    return this.child.kill();
  }

  private emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }
}

type ForkFn = (modulePath: string, ...rest: unknown[]) => unknown;

/**
 * Sends Playwright's download fork to a utility process while `run` is in
 * flight, and restores the real `fork` afterwards. Any other fork goes to
 * the real one.
 */
export async function withDownloadForkInUtilityProcess<T>(
  childProcess: { fork: ForkFn },
  utility: UtilityProcessApi,
  shimPath: string,
  onProgress: (done: number, total: number) => void,
  run: () => Promise<T>,
): Promise<T> {
  const realFork = childProcess.fork;
  childProcess.fork = (modulePath: string, ...rest: unknown[]) => {
    if (typeof modulePath !== "string" || !modulePath.endsWith(DOWNLOAD_ENTRY))
      return realFork(modulePath, ...rest);
    const child = utility.fork(shimPath, [modulePath], {
      serviceName: "MCPJam Chromium download",
      stdio: "pipe",
    });
    return new UtilityForkAdapter(child, onProgress);
  };
  try {
    return await run();
  } finally {
    childProcess.fork = realFork;
  }
}

/** The part of Playwright's registry this module uses. */
interface PlaywrightRegistry {
  resolveBrowsers(names: string[], options: Record<string, never>): unknown[];
  install(executables: unknown[], options?: { force?: boolean }): Promise<void>;
}

async function loadUtilityProcess(): Promise<UtilityProcessApi> {
  const { utilityProcess } = await import("electron");
  if (!utilityProcess)
    throw new Error("this desktop app build has no Electron utility process");
  return utilityProcess;
}

/**
 * Install Playwright's Chromium in the desktop app. Same contract as
 * `runPlaywrightChromiumInstall`: percent progress, and a thrown error the
 * pane can show.
 */
export async function installChromiumInElectron(
  onProgress: (percent: number) => void = () => {},
): Promise<void> {
  const utility = await loadUtilityProcess();
  // coreBundle's `registry` export is the registry module; its instance is
  // `registry.registry`. `resolveBrowsers(["chromium"])` picks what the CLI's
  // `install chromium` does: Chromium, its headless shell and ffmpeg.
  const { registry } = (
    require("playwright-core/lib/coreBundle") as {
      registry: { registry: PlaywrightRegistry };
    }
  ).registry;
  const childProcess = require("node:child_process") as { fork: ForkFn };
  const shimDir = await mkdtemp(join(tmpdir(), "mcpjam-chromium-"));
  const shimPath = join(shimDir, "download-shim.cjs");
  try {
    await writeFile(shimPath, DOWNLOAD_SHIM_SOURCE, "utf8");
    await withDownloadForkInUtilityProcess(
      childProcess,
      utility,
      shimPath,
      (done, total) => onProgress(Math.min(100, Math.floor((done / total) * 100))),
      () => registry.install(registry.resolveBrowsers(["chromium"], {})),
    );
  } finally {
    await rm(shimDir, { recursive: true, force: true });
  }
}
