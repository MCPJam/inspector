import { expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { TaskRecovery } from "../task-conformance-recovery";
import {
  timeoutSnapshot,
  type TaskRunState,
} from "../run-task-conformance-groups";

const hosted = vi.hoisted(() => vi.fn(() => false));
vi.mock("@/lib/apis/mode-client", () => ({ isHostedMode: hosted }));

it("requires a saved hosted server before creating a task", async () => {
  hosted.mockReturnValue(true);
  try {
    await expect(new TaskRecovery("unsaved").session()).rejects.toThrow("Save this server");
  } finally {
    hosted.mockReturnValue(false);
  }
});

it("keeps the History id and original inputs only in the matching local project", async () => {
  vi.stubGlobal("crypto", webcrypto);
  try {
    const target = { projectId: "p", serverId: "s" };
    const saved = new TaskRecovery("server", target);
    saved.start();
    saved.attach("history-id");
    const state: TaskRunState = {
      options: { toolName: "original", checkIds: ["tasks-inline-result"] },
      index: 0,
      inFlight: false,
      results: [],
      started: Date.now(),
      deadline: Date.now() + 45000,
      seconds: 45,
    };
    await (await saved.session()).save(state, timeoutSnapshot(state, "server"));
    expect(saved.retained).toBe(true);
    const signal = new AbortController().signal;
    expect(
      await new TaskRecovery("server", {
        ...target,
        projectId: "different",
      }).restore(signal),
    ).toBeUndefined();
    const reopened = new TaskRecovery("server", target);
    expect(await reopened.restore(signal)).toEqual(state);
    expect(reopened.resumeRunId).toBe("history-id");
    const expired = { ...state, deadline: Date.now() - 1 };
    await (await reopened.session()).save(expired, timeoutSnapshot(expired, "server"));
    const late = new TaskRecovery("server", target);
    expect(await late.restore(signal)).toEqual(expired);
    expect(late.retained).toBe(false);
    expect(late.resumeRunId).toBe("history-id");
    const stale = await reopened.session();
    vi.stubGlobal("navigator", { locks: { request: (_: string, write: () => void) => {
      reopened.start();
      write();
    } } });
    await expect(stale.save(state, timeoutSnapshot(state, "server"))).rejects.toThrow("run changed");
    await reopened.finish();
    expect(
      await new TaskRecovery("server", target).restore(signal),
    ).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});
