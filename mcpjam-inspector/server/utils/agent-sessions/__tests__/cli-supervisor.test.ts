import { afterEach, describe, expect, it } from "vitest";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  AgentCliLaunchError,
  AgentCliSupervisor,
  type AgentCliProcess,
} from "../cli-supervisor.js";

const FIXTURE = fileURLToPath(
  new URL("./fixtures/fake-agent-cli.mjs", import.meta.url),
);

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

async function waitFor(check: () => boolean, ms = 5_000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function readLine(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  reader.releaseLock();
  return text.trim();
}

const TreeLineSchema = z.object({ grandchild: z.number().int() });

const supervisors: AgentCliSupervisor[] = [];
function makeSupervisor(maxConcurrentProcesses = 4): AgentCliSupervisor {
  const supervisor = new AgentCliSupervisor({
    limits: { maxConcurrentProcesses, terminationGraceMs: 1_000 },
  });
  supervisors.push(supervisor);
  return supervisor;
}

function launch(
  supervisor: AgentCliSupervisor,
  mode: string,
  sessionId = "s1",
): Promise<AgentCliProcess> {
  return supervisor.launch({
    sessionId,
    executable: process.execPath,
    args: [FIXTURE, mode],
    cwd: tmpdir(),
    env: { PATH: process.env.PATH ?? "" },
  });
}

afterEach(async () => {
  await Promise.all(supervisors.splice(0).map((s) => s.stopAll()));
});

describe.skipIf(process.platform === "win32")("AgentCliSupervisor", () => {
  it("starts a process with stdio pipes", async () => {
    const proc = await launch(makeSupervisor(), "echo");
    const writer = proc.stdin.getWriter();
    await writer.write(new TextEncoder().encode("ping\n"));
    writer.releaseLock();
    expect(await readLine(proc.stdout)).toBe("ping");
    await waitFor(() => proc.stderrTail().includes("fake agent ready"));
    expect(await proc.stop()).toMatch(/graceful|forced/);
    expect(await proc.exited).toMatchObject({ signal: "SIGTERM" });
  });

  it("refuses a bare command name, a relative cwd and a denied flag", async () => {
    const supervisor = makeSupervisor();
    const base = {
      sessionId: "s1",
      executable: process.execPath,
      args: [FIXTURE, "echo"],
      cwd: tmpdir(),
      env: {},
    };
    await expect(
      supervisor.launch({ ...base, executable: "node" }),
    ).rejects.toBeInstanceOf(AgentCliLaunchError);
    await expect(
      supervisor.launch({ ...base, cwd: "relative/dir" }),
    ).rejects.toBeInstanceOf(AgentCliLaunchError);
    await expect(
      supervisor.launch({
        ...base,
        args: [FIXTURE, "--dangerously-skip-permissions"],
      }),
    ).rejects.toThrow();
    expect(supervisor.activeCount()).toBe(0);
  });

  it("refuses to launch on a platform without tree ownership proof", async () => {
    const supervisor = new AgentCliSupervisor({ platform: "win32" });
    await expect(launch(supervisor, "echo")).rejects.toThrow(/win32/);
  });

  it("enforces the concurrency ceiling and frees the slot on exit", async () => {
    const supervisor = makeSupervisor(2);
    const [a] = await Promise.all([
      launch(supervisor, "echo", "a"),
      launch(supervisor, "echo", "b"),
    ]);
    await expect(launch(supervisor, "echo", "c")).rejects.toThrow(
      /Too many agent processes/,
    );
    await a.stop();
    await a.exited;
    expect(supervisor.activeCount()).toBe(1);
    const c = await launch(supervisor, "echo", "c");
    expect(c.pid).toBeGreaterThan(0);
  });

  it("stops the whole process tree", async () => {
    const proc = await launch(makeSupervisor(), "tree");
    const { grandchild } = TreeLineSchema.parse(
      JSON.parse(await readLine(proc.stdout)),
    );
    expect(isAlive(grandchild)).toBe(true);
    await proc.stop();
    await waitFor(() => !isAlive(grandchild));
    expect(isAlive(proc.pid)).toBe(false);
  });

  it("reports a crash, frees the slot and stops the orphans", async () => {
    const supervisor = makeSupervisor(1);
    const proc = await launch(supervisor, "tree");
    const { grandchild } = TreeLineSchema.parse(
      JSON.parse(await readLine(proc.stdout)),
    );
    process.kill(proc.pid, "SIGKILL");
    expect(await proc.exited).toMatchObject({ signal: "SIGKILL" });
    expect(supervisor.activeCount()).toBe(0);
    await waitFor(() => !isAlive(grandchild));
  });

  it("fails a launch whose process dies at once, with its last words", async () => {
    const supervisor = makeSupervisor();
    const outcome = await launch(supervisor, "exit").then(
      async (proc) => ({ proc, exit: await proc.exited }),
      (error: unknown) => ({ error }),
    );
    // Depending on timing the process is either refused at start (it was gone
    // before its identity could be read) or started and then exited 3.
    if ("error" in outcome) {
      expect(String(outcome.error)).toMatch(/exited as it started/);
    } else {
      expect(outcome.exit.exitCode).toBe(3);
      expect(outcome.proc.stderrTail()).toContain("no login found");
    }
    await waitFor(() => supervisor.activeCount() === 0);
  });
});
