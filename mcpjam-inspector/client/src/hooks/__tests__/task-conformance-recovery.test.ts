import { expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { TaskRecovery } from "../task-conformance-recovery";
import {
  timeoutSnapshot,
  type TaskRunState,
} from "../run-task-conformance-groups";

vi.mock("@/lib/apis/mode-client", () => ({ isHostedMode: () => false }));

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
    await reopened.finish();
    expect(
      await new TaskRecovery("server", target).restore(signal),
    ).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});
