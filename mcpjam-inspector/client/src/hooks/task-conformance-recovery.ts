import type { MCPTasksConformanceResult } from "@mcpjam/sdk";
import { toConformanceReport } from "@mcpjam/sdk/browser";
import { markAutofilled } from "@/shared/conformance-autofill-preview";
import type { AutofilledRun } from "./use-autofilled-run";
import { delay } from "@/lib/delay";
import { isHostedMode } from "@/lib/apis/mode-client";
import {
  type TaskRunState,
  type TaskSession,
} from "./run-task-conformance-groups";

type Target = { projectId: string; serverId: string };
type Stored = {
  runId: string;
  version: number;
  state: string;
  deadline: number;
  busyUntil: number;
};
export type TaskStore = {
  load: (args: Target) => Promise<Stored | null>;
  save: (
    args: Target &
      Omit<Stored, "busyUntil"> & { report: string; request?: string },
  ) => Promise<number | null>;
};

async function localKey(identity: string) {
  if (!globalThis.crypto?.subtle) return undefined;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(identity),
  );
  return (
    "mcpjam:conformance:tasks:" +
    Array.from(new Uint8Array(digest), (x) =>
      x.toString(16).padStart(2, "0"),
    ).join("")
  );
}

function read(key: string): Stored | null {
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    localStorage.removeItem(key);
    return null;
  }
}

export class TaskRecovery {
  private readonly key: Promise<string | undefined> | undefined;
  private readonly remote?: Target;
  private readonly hasHistory: boolean;
  private store?: TaskStore;
  private resolveStore?: (store: TaskStore) => void;
  private readonly ready = new Promise<TaskStore>((resolve) => {
    this.resolveStore = resolve;
  });
  private resolveId?: (id?: string) => void;
  private pendingId?: Promise<string | undefined>;
  private current?: Stored;
  private generation = 0;
  resumeRunId?: string;
  preview?: MCPTasksConformanceResult;
  detached = false;
  retained = false;

  constructor(identity: string, target?: Target, private readonly autofill?: AutofilledRun) {
    this.remote = isHostedMode() ? target : undefined;
    this.hasHistory = !!target;
    // Local recovery is keyed by server, not account. A later user of this
    // browser must never see or replay a previous account's private inputs.
    this.key = isHostedMode() || autofill
      ? undefined
      : localKey(
          JSON.stringify([identity, target?.projectId, target?.serverId]),
        );
  }
  bind(store: TaskStore) {
    this.store = store;
    this.resolveStore?.(store);
  }
  attach(id?: string) {
    this.resolveId?.(id);
  }
  start(stored?: Stored) {
    this.generation++;
    this.resolveId?.();
    this.current = stored;
    this.resumeRunId =
      this.hasHistory && !stored?.runId.startsWith("local-")
        ? stored?.runId
        : undefined;
    this.preview = undefined;
    this.detached = false;
    this.retained = !!stored;
    this.pendingId =
      this.hasHistory && !stored
        ? new Promise((resolve) => {
            this.resolveId = resolve;
          })
        : undefined;
  }
  async restore(signal: AbortSignal) {
    const generation = this.generation;
    const key = await this.key;
    let saved = this.remote
      ? await (await this.ready).load(this.remote)
      : key
        ? read(key)
        : null;
    // Let the sending tab finish, or let its lease lapse before recording a lost response.
    while (
      saved &&
      saved.busyUntil > Date.now() &&
      saved.deadline > Date.now()
    ) {
      await delay(Math.min(1000, saved.busyUntil - Date.now()), signal);
      saved = this.remote
        ? await this.store!.load(this.remote)
        : key
          ? read(key)
          : null;
    }
    if (!saved || signal.aborted || generation !== this.generation) return;
    const state: TaskRunState = JSON.parse(saved.state);
    state.deadline = saved.deadline;
    if (state.deadline <= Date.now() && key) localStorage.removeItem(key);
    this.start(saved);
    this.retained = state.deadline > Date.now();
    return state;
  }
  async session(
    signal?: AbortSignal,
    state?: TaskRunState,
  ): Promise<TaskSession> {
    const generation = this.generation;
    const key = await this.key;
    if (isHostedMode() && !this.remote)
      throw new Error("Save this server to the project, then run the Tasks checks again.");
    const runId =
      this.current?.runId ??
      (await this.pendingId) ??
      (this.remote ? undefined : "local-" + crypto.randomUUID());
    signal?.throwIfAborted();
    if (!runId)
      throw new Error("Couldn't save this run, so no task was started. Try running the checks again.");
    const assertActive = () => {
        signal?.throwIfAborted();
        if (generation !== this.generation) throw new Error("This run changed while you were viewing it. Run the checks again to see current results.");
    };
    let version = this.current?.version ?? 0;
    return {
      state,
      save: async (next, preview, group) => {
        assertActive();
        this.preview = preview;
        const data = {
          runId,
          version,
          deadline: next.deadline,
          state: JSON.stringify(next),
        };
        if (this.remote) {
          this.retained = true;
          const saved = await this.store!.save({
            ...this.remote,
            ...data,
            report: JSON.stringify(markAutofilled(toConformanceReport(preview), this.autofill?.checkIds)),
            ...(group
              ? {
                  request: JSON.stringify({
                    ...group,
                    taskStep: { resume: next.partial?.nextPoll },
                  }),
                }
              : {}),
          });
          if (!saved) return this.lost();
          version = saved;
          return group ? { runId, version } : undefined;
        }
        if (key) {
          const write = () => {
            assertActive();
            const existing = read(key);
            if (
              version &&
              (existing?.version !== version || existing.runId !== runId)
            )
              return this.lost();
            localStorage.setItem(
              key,
              JSON.stringify({
                ...data,
                version: ++version,
                busyUntil: group ? Date.now() + 12000 : 0,
              }),
            );
            this.current = { ...data, version, busyUntil: 0 };
            this.retained = true;
          };
          if (navigator.locks) await navigator.locks.request(key, write);
          else write();
        }
      },
    };
  }
  private lost(): never {
    this.detached = true;
    throw new Error(
      "This run ended or continued in another tab. Check History for results.",
    );
  }
  async finish() {
    if (!this.remote) this.retained = false;
    const current = this.current;
    const key = await this.key;
    if (key && current) {
      const existing = read(key);
      if (
        existing?.runId === current.runId &&
        existing.version === current.version
      )
        localStorage.removeItem(key);
    }
  }
}
