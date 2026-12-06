/**
 * The process owner for local coding-agent sessions: the "user-installed CLI"
 * launch profile.
 *
 * It sits BESIDE `harness/local/supervisor.ts`, not inside it. That supervisor
 * starts verified vendor packs with a synthetic home, stdin closed and a
 * 30-minute wall clock: the right profile for a supervised harness turn and
 * the wrong one for an interactive ACP session, which needs the user's own
 * CLI, their real home (that is where their subscription login lives), a
 * stdin pipe for JSON-RPC, and a lifetime measured in hours. Loosening those
 * limits there would weaken the harness profiles, so this module reuses the
 * same primitives instead and keeps the same invariants:
 *
 *   - absolute executable and working directory, resolved by the registry at
 *     detection time; there is no spawn-time `PATH` lookup;
 *   - structured argv through the harness argv policy, `shell: false`;
 *   - every process is a group leader with a recorded birth identity, read
 *     right after spawn, so a stop can prove the tree is ours before
 *     signalling it;
 *   - a concurrency ceiling across all sessions, reserved synchronously;
 *   - whole-tree termination, graceful then forced, through
 *     `terminateOwnedProcessGroup`; descendants left behind when the root
 *     exits on its own are snapshotted at exit and stopped by identity.
 *
 * TRUST MODEL: none of this is isolation. The CLI runs as the OS user, with
 * the user's environment and home, and can do anything the user can. What
 * bounds the agent is the CLI's own permission prompts, which reach the user
 * through ACP `session/request_permission`. This module bounds only what the
 * Inspector STARTS and guarantees what it can STOP.
 *
 * POSIX only. On Windows the harness proves tree ownership with a verified
 * Job Object launcher this profile does not have, so launches are refused.
 */
import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { Writable, type Readable } from "node:stream";
import { logger } from "../logger.js";
import { assertArgvAllowed } from "../harness/local/argv-policy.js";
import {
  listGroupMembers,
  probeProcess,
  terminateOwnedProcess,
  terminateOwnedProcessGroup,
  type ProcessBirthIdentity,
} from "../harness/local/process-identity.js";

export interface AgentCliLimits {
  /** Live agent processes across ALL sessions. */
  maxConcurrentProcesses: number;
  /** SIGTERM to SIGKILL grace when stopping a tree. */
  terminationGraceMs: number;
  /** Bytes of stderr kept (the most recent) for crash diagnosis. */
  stderrTailBytes: number;
}

export const DEFAULT_AGENT_CLI_LIMITS: AgentCliLimits = {
  maxConcurrentProcesses: 8,
  terminationGraceMs: 5_000,
  stderrTailBytes: 16 * 1024,
};

export interface AgentCliLaunchRequest {
  sessionId: string;
  /** Absolute path resolved by the registry. Never a bare name. */
  executable: string;
  args: readonly string[];
  /** Absolute working directory. */
  cwd: string;
  env: Record<string, string>;
}

export interface AgentCliExit {
  exitCode: number | null;
  signal: string | null;
}

export type AgentCliStopOutcome =
  | "already-gone"
  | "graceful"
  | "forced"
  | "escaped"
  | "not-owned"
  | "unknown";

export interface AgentCliProcess {
  pid: number;
  stdin: WritableStream<Uint8Array>;
  stdout: ReadableStream<Uint8Array>;
  /** The most recent stderr output, bounded by `stderrTailBytes`. */
  stderrTail: () => string;
  /** Resolves once the root process has exited, for any reason. */
  exited: Promise<AgentCliExit>;
  /** Stop the whole tree. Idempotent; resolves when it is gone or unprovable. */
  stop: () => Promise<AgentCliStopOutcome>;
}

export class AgentCliLaunchError extends Error {}

/** A web stream over a child's stdout, pausing the pipe under backpressure. */
function webReadable(source: Readable): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      source.on("data", (chunk: Buffer) => {
        controller.enqueue(new Uint8Array(chunk));
        if ((controller.desiredSize ?? 1) <= 0) source.pause();
      });
      source.once("end", () => controller.close());
      source.once("error", (error) => controller.error(error));
    },
    pull() {
      source.resume();
    },
    cancel() {
      source.destroy();
    },
  });
}

const SUPPORTED_PLATFORMS: ReadonlySet<NodeJS.Platform> = new Set([
  "linux",
  "darwin",
]);

export class AgentCliSupervisor {
  private readonly limits: AgentCliLimits;
  private readonly platform: NodeJS.Platform;
  /** Slots held by launches in flight and by roots that have not exited. */
  private reserved = 0;
  private readonly live = new Set<AgentCliProcess>();

  constructor(
    options: { limits?: Partial<AgentCliLimits>; platform?: NodeJS.Platform } = {},
  ) {
    this.limits = { ...DEFAULT_AGENT_CLI_LIMITS, ...options.limits };
    this.platform = options.platform ?? process.platform;
  }

  activeCount(): number {
    return this.reserved;
  }

  async launch(request: AgentCliLaunchRequest): Promise<AgentCliProcess> {
    if (!SUPPORTED_PLATFORMS.has(this.platform)) {
      throw new AgentCliLaunchError(
        `Local agent sessions are not available on ${this.platform}: this ` +
          `Inspector cannot prove it owns a process tree there.`,
      );
    }
    if (!isAbsolute(request.executable)) {
      throw new AgentCliLaunchError(
        `Refusing to start ${JSON.stringify(request.executable)}: only an ` +
          `absolute path resolved at detection time is launched.`,
      );
    }
    if (!isAbsolute(request.cwd)) {
      throw new AgentCliLaunchError(
        "Refusing to start an agent in a relative working directory.",
      );
    }
    assertArgvAllowed(request.args);

    // Reserved before anything can yield, so concurrent launches cannot all
    // read the same count and overshoot the ceiling.
    if (this.reserved >= this.limits.maxConcurrentProcesses) {
      throw new AgentCliLaunchError(
        `Too many agent processes are running (limit ` +
          `${this.limits.maxConcurrentProcesses}). Stop a session first.`,
      );
    }
    this.reserved += 1;
    let slotHeld = true;
    const releaseSlot = (): void => {
      if (!slotHeld) return;
      slotHeld = false;
      this.reserved -= 1;
    };

    const child = spawn(request.executable, [...request.args], {
      cwd: request.cwd,
      env: request.env,
      stdio: ["pipe", "pipe", "pipe"],
      // A process-group leader, so the whole tree can be signalled.
      detached: true,
      shell: false,
      windowsHide: true,
    });

    // Listeners attach synchronously: an unhandled 'error' event would take
    // the Inspector down, and a fast exit must not be missed.
    let stderrTail = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-this.limits.stderrTailBytes);
    });
    const spawnFailure: { error: Error | null } = { error: null };
    let exitRecord: AgentCliExit | null = null;
    let resolveExited!: (exit: AgentCliExit) => void;
    const exited = new Promise<AgentCliExit>((resolve) => {
      resolveExited = resolve;
    });
    const recordExit = (exit: AgentCliExit): void => {
      if (exitRecord) return;
      exitRecord = exit;
      releaseSlot();
      resolveExited(exit);
    };
    child.on("error", (error) => {
      spawnFailure.error = error;
      logger.warn("[agent-sessions] agent process error", {
        sessionId: request.sessionId,
        error: error.message,
      });
      recordExit({ exitCode: null, signal: null });
    });
    // Descendants that outlive their root are only provably ours while the
    // exit is fresh, so their identities are snapshotted at that instant.
    let orphanSnapshot: ReturnType<typeof listGroupMembers> | null = null;
    child.on("exit", () => {
      if (child.pid !== undefined) {
        orphanSnapshot = listGroupMembers(child.pid, this.platform);
      }
    });
    child.on("close", (code, signal) => {
      recordExit({ exitCode: code, signal });
    });

    const pid = child.pid;
    if (pid === undefined) {
      // Spawn failed (ENOENT, EACCES); the 'error' event follows on its own.
      await exited;
      throw new AgentCliLaunchError(
        `The agent CLI could not be started: ${spawnFailure.error?.message ?? "no process id"}`,
      );
    }

    const probe = await probeProcess(pid, this.platform);
    if (probe.state !== "alive") {
      child.kill("SIGKILL");
      await exited;
      const said = stderrTail.trim().slice(-500);
      throw new AgentCliLaunchError(
        `The agent CLI exited as it started` +
          (said ? `: ${said}` : ", with nothing on stderr."),
      );
    }
    const birthIdentity: ProcessBirthIdentity = probe.identity;

    let stopping: Promise<AgentCliStopOutcome> | null = null;
    const stop = (): Promise<AgentCliStopOutcome> => {
      stopping ??= this.stopTree(pid, birthIdentity, () => orphanSnapshot);
      return stopping;
    };

    const handle: AgentCliProcess = {
      pid,
      stdin: Writable.toWeb(child.stdin),
      stdout: webReadable(child.stdout),
      stderrTail: () => stderrTail,
      exited,
      stop,
    };
    this.live.add(handle);
    void exited.then(() => {
      // A root that exits on its own may leave descendants; stop them by the
      // identities captured at exit. Stop is idempotent, so a caller's own
      // stop and this one share one termination.
      void stop().finally(() => this.live.delete(handle));
    });
    return handle;
  }

  private async stopTree(
    pid: number,
    birthIdentity: ProcessBirthIdentity,
    snapshot: () => ReturnType<typeof listGroupMembers> | null,
  ): Promise<AgentCliStopOutcome> {
    const result = await terminateOwnedProcessGroup({
      pid,
      birthIdentity,
      graceMs: this.limits.terminationGraceMs,
      platform: this.platform,
    });
    if (result.outcome !== "already-gone" && result.outcome !== "unknown") {
      return result.outcome;
    }
    // The root was already gone, so the group cannot be signalled safely as a
    // whole. Stop each member recorded at exit, verified by birth identity.
    const members = (await snapshot()) ?? [];
    const outcomes = await Promise.all(
      members
        .filter((member) => member.pid !== pid)
        .map((member) =>
          terminateOwnedProcess({
            pid: member.pid,
            identity: member.identity,
            graceMs: this.limits.terminationGraceMs,
            platform: this.platform,
          }),
        ),
    );
    if (outcomes.includes("escaped")) return "escaped";
    if (outcomes.includes("unknown")) return "unknown";
    if (result.outcome === "unknown") {
      logger.warn("[agent-sessions] agent process group could not be proven empty", {
        pid,
        reason: result.reason,
      });
      return "unknown";
    }
    return "already-gone";
  }

  /** Stop every live agent process. For Inspector shutdown. */
  async stopAll(): Promise<void> {
    await Promise.all([...this.live].map((handle) => handle.stop()));
  }
}
