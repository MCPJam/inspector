/**
 * What a conformance scenario needs to ask the OS about the tree it started:
 * is a pid alive, what are its descendants, what does its environment hold,
 * what does it listen on, plus the mock upstream and gateway it runs against.
 *
 * Windows has none of `ps`, `pgrep` or `lsof`, so each check has a Windows arm
 * that asks the OS directly: `tasklist` for liveness, `netstat -ano` for
 * listeners, CIM for the parent/child tree.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { readFile } from "node:fs/promises";
import net from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileP = promisify(execFile);
const WIN = process.platform === "win32";
const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url));

async function readDarwinGroup(pgid: number): Promise<string> {
  const { stdout } = await execFileP("/bin/ps", ["-o", "pid=,pgid=,state=", "-g", String(pgid)], {
    timeout: 1000, maxBuffer: 64 * 1024, env: {},
  });
  return stdout;
}

// A later observation, not evidence of ownership or a reason to change Stop's verdict.
export async function describeStopGroup(pgid: number, tree: readonly number[], read = readDarwinGroup) {
  const counts = { inTree: 0, outsideTree: 0, dead: 0, otherGroup: 0 };
  let output: string;
  try {
    output = await read(pgid);
  } catch (error) {
    // Darwin ps exits 1 with no output when the last member has gone.
    if (error instanceof Error && "code" in error && error.code === 1 &&
        "stdout" in error && error.stdout === "" && "stderr" in error && error.stderr === "") return counts;
    return null;
  }
  if (!output.trim()) return counts;
  const known = new Set(tree);
  for (const row of output.trim().split("\n")) {
    const fields = row.trim().split(/\s+/);
    if (fields.length !== 3 || !/^\d+$/.test(fields[0]!) || !/^\d+$/.test(fields[1]!)) return null;
    if (Number(fields[1]) !== pgid) counts.otherGroup++;
    else if (/^[ZXx]/.test(fields[2]!)) counts.dead++;
    else if (known.has(Number(fields[0]))) counts.inTree++;
    else counts.outsideTree++;
  }
  return counts;
}

const powershell = (script: string) =>
  execFileP("powershell.exe", ["-NoProfile", "-NonInteractive", "-InputFormat", "None", "-Command", script], {
    windowsHide: true,
  });

export async function running(pid: number): Promise<boolean> {
  if (WIN) {
    try {
      const { stdout } = await execFileP("tasklist", ["/FI", `PID eq ${pid}`, "/NH", "/FO", "CSV"]);
      return stdout.includes(`"${pid}"`);
    } catch {
      return false;
    }
  }
  try {
    const state = (await execFileP("ps", ["-o", "stat=", "-p", String(pid)])).stdout.trim();
    return state.length > 0 && !state.startsWith("Z");
  } catch {
    return false;
  }
}

/** A Windows process-table row: its pid, the pid it names as parent, and its start as a FILETIME (null when CIM hides it). */
export type ProcessRow = { pid: number; parent: number; started: bigint | null };

/**
 * `pid`'s descendants in a Windows process table. A process keeps its parent's
 * pid as `ParentProcessId` after that parent exits, and Windows reuses pids
 * soon after: a bridge that lands on such a pid would claim everything the
 * dead process started, on a CI runner the whole system (wininit, services,
 * svchost and their sockets). A child cannot start before its parent, so a
 * row older than its claimed parent belongs to an earlier holder of the pid
 * and is skipped. A root missing from the table has no start to compare, so
 * nothing is claimed for it.
 */
export function descendantsInTable(rows: readonly ProcessRow[], pid: number): number[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const childrenOf = new Map<number, ProcessRow[]>();
  for (const row of rows) childrenOf.set(row.parent, [...(childrenOf.get(row.parent) ?? []), row]);
  const found: number[] = [];
  const seen = new Set([pid]);
  const queue = [pid];
  while (queue.length > 0) {
    const parent = byPid.get(queue.shift()!);
    if (parent?.started == null) continue;
    for (const child of childrenOf.get(parent.pid) ?? []) {
      if (seen.has(child.pid) || child.started == null || child.started < parent.started) continue;
      seen.add(child.pid);
      found.push(child.pid);
      queue.push(child.pid);
    }
  }
  return found;
}

/** One `<pid> <parent pid> <FILETIME or ->` line per process. */
const PROCESS_TABLE =
  "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { '-' })\" }";

export function parseProcessTable(stdout: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^(\d+)\s+(\d+)\s+(\d+|-)$/.exec(line.trim());
    if (match) rows.push({ pid: Number(match[1]), parent: Number(match[2]), started: match[3] === "-" ? null : BigInt(match[3]!) });
  }
  return rows;
}

export async function descendants(pid: number): Promise<number[]> {
  if (WIN) {
    // Throws rather than answering "no descendants" when the table could not
    // be read: an empty tree passes the listener and survivor checks without
    // looking.
    const { stdout } = await powershell(PROCESS_TABLE);
    const rows = parseProcessTable(stdout);
    if (!rows.some((row) => row.started !== null)) {
      throw new Error(`the Windows process table had no readable rows: ${JSON.stringify(stdout.slice(0, 200))}`);
    }
    return descendantsInTable(rows, pid);
  }
  const out: number[] = [];
  const walk = async (parent: number) => {
    let kids = "";
    try {
      kids = (await execFileP("pgrep", ["-P", String(parent)])).stdout;
    } catch {
      return; // `pgrep` exits 1 for a process with no children.
    }
    for (const kid of kids.split(/\r?\n/).map((s) => Number(s.trim())).filter(Boolean)) {
      out.push(kid);
      await walk(kid);
    }
  };
  await walk(pid);
  return out;
}

/**
 * A process's environment: /proc on Linux, `ps -E` on macOS. `null` when it
 * cannot be read, which is every process on Windows: nothing short of reading
 * another process's memory shows its environment there.
 */
export async function processEnvironment(pid: number): Promise<string | null> {
  if (WIN) return null;
  try {
    return (await readFile(`/proc/${pid}/environ`, "utf8")).replace(/\0/g, "\n");
  } catch {
    try {
      return (await execFileP("ps", ["-E", "-o", "command=", "-p", String(pid)])).stdout;
    } catch {
      return null;
    }
  }
}

/**
 * The TCP sockets a process listens on, as `<address> (LISTEN)` (the shape
 * `lsof` gives), or `null` when they could not be read, so a loopback check
 * that could not look fails instead of passing. `lsof` exits 1 with nothing on
 * stdout for a process with no listening socket, the clean case; it may still
 * warn on stderr, so stdout alone decides.
 */
export async function listeners(pid: number): Promise<string[] | null> {
  if (WIN) {
    try {
      return (await execFileP("netstat", ["-ano"])).stdout
        .split(/\r?\n/)
        .map((line) => line.trim().split(/\s+/))
        .filter((f) => f[0] === "TCP" && f[3] === "LISTENING" && f[4] === String(pid))
        .map((f) => `${f[1]} (LISTEN)`);
    } catch {
      return null;
    }
  }
  try {
    return (await execFileP("lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN"])).stdout
      .split("\n").slice(1).filter(Boolean).map((line) => line.split(/\s+/).slice(-2).join(" "));
  } catch (error) {
    const failed = error as { code?: unknown; stdout?: unknown };
    return failed.code === 1 && failed.stdout === "" ? [] : null;
  }
}

/** Every listener in a process tree, or `null` when any process's could not be read. */
export async function treeListeners(pids: number[]): Promise<string[] | null> {
  const found = await Promise.all(pids.map(listeners));
  return found.every((entry): entry is string[] => entry !== null) ? found.flat() : null;
}

export const isLoopbackListener = (listener: string) => /^(127\.|\[?::1\]?:)/.test(listener);

export const freePort = () =>
  new Promise<number>((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      server.close(() => resolve(port));
    });
  });

/** A helper script of this directory (mock upstream, gateway), started with a
 *  narrow environment, answering with the port it printed on its first line. */
export async function startHelper(
  script: string,
  env: Record<string, string>,
  helpers: ChildProcess[],
): Promise<{ child: ChildProcess; port: number; stderr: string[] }> {
  const base: Record<string, string> = { PATH: process.env.PATH ?? "" };
  for (const name of ["SystemRoot", "SYSTEMROOT", "windir", "TEMP", "TMP", "MOCK_LATENCY_MS"]) {
    const value = process.env[name];
    if (value !== undefined) base[name] = value;
  }
  const child = spawn(process.execPath, [join(SCRIPT_DIR, script)], {
    env: { ...base, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  helpers.push(child);
  const stderr: string[] = [];
  let tail = "";
  child.stderr!.on("data", (chunk) => {
    tail += String(chunk);
    const lines = tail.split("\n");
    tail = lines.pop() ?? "";
    for (const line of lines) if (line !== "") stderr.push(line);
  });
  const port = await new Promise<number>((resolve, reject) => {
    let buffered = "";
    child.stdout!.on("data", (chunk) => {
      buffered += String(chunk);
      const newline = buffered.indexOf("\n");
      if (newline < 0) return;
      try { resolve(JSON.parse(buffered.slice(0, newline)).port); }
      catch (error) { reject(new Error(`${script} printed ${JSON.stringify(buffered)}: ${String(error)}`)); }
    });
    child.on("exit", (code) => reject(new Error(`${script} exited ${code}\n${stderr.slice(-10).join("\n")}`)));
  });
  return { child, port, stderr };
}

export async function stopHelpers(helpers: ChildProcess[], graceMs = 2_000): Promise<void> {
  await Promise.all(
    helpers.splice(0).map(
      (child) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) return resolve();
          const timer = setTimeout(() => {
            child.kill("SIGKILL");
            resolve();
          }, graceMs);
          child.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
          child.kill("SIGTERM");
        }),
    ),
  );
}
