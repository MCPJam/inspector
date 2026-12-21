import { describe, expect, it } from "vitest";
import { createHeadlessSessionState } from "../headless-session-state.js";

const owner = {
  projectId: "p1",
  harnessId: "claude-code",
  ownerType: "eval-case",
  evalIterationId: "it-1",
  evalExecutionAttemptId: "it-1:attempt-1",
  modelId: "claude-haiku-4.5",
};

describe("a headless run's session state", () => {
  it("resumes a lane's next turn from what its last turn committed", () => {
    const store = createHeadlessSessionState(() => 1_000);
    const first = store.post("claim", { ...owner, leaseId: "l1", leaseTtlMs: 60_000, runtimeFingerprint: "f1" });
    expect(first).toEqual({ ok: true, payload: { ok: true, state: null, stateVersion: 0, fingerprintChanged: false } });
    expect(
      store.post("commit", { ...owner, leaseId: "l1", expectedStateVersion: 0, harnessSessionId: "s1", resumeState: { at: 1 }, computerId: "m:r", runtimeFingerprint: "f1" }).ok,
    ).toBe(true);

    const second = store.post("claim", { ...owner, leaseId: "l2", leaseTtlMs: 60_000, runtimeFingerprint: "f1" });
    expect(second).toEqual({
      ok: true,
      payload: { ok: true, state: { harnessSessionId: "s1", resumeState: { at: 1 }, computerId: "m:r" }, stateVersion: 1, fingerprintChanged: false },
    });
    // Another iteration is another lane.
    const other = store.post("claim", { ...owner, evalIterationId: "it-2", leaseId: "l3", leaseTtlMs: 60_000, runtimeFingerprint: "f1" });
    expect(other).toMatchObject({ ok: true, payload: { state: null, stateVersion: 0 } });
  });

  it("refuses a stale commit and a second live lease, and starts fresh on a changed runtime", () => {
    const store = createHeadlessSessionState(() => 1_000);
    store.post("claim", { ...owner, leaseId: "l1", leaseTtlMs: 60_000, runtimeFingerprint: "f1" });
    expect(store.post("claim", { ...owner, leaseId: "l9", leaseTtlMs: 60_000 })).toEqual({
      ok: false, status: 409, error: "harness_turn_in_progress",
    });
    expect(store.post("commit", { ...owner, leaseId: "l1", expectedStateVersion: 5 })).toMatchObject({ ok: false, status: 409 });
    store.post("commit", { ...owner, leaseId: "l1", expectedStateVersion: 0, harnessSessionId: "s1", resumeState: {}, computerId: "c", runtimeFingerprint: "f1" });
    expect(store.post("claim", { ...owner, leaseId: "l2", leaseTtlMs: 60_000, runtimeFingerprint: "f2" })).toMatchObject({
      ok: true, payload: { state: null, stateVersion: 1, fingerprintChanged: true },
    });
  });

  it("answers what a local run can't do as unavailable", () => {
    const store = createHeadlessSessionState();
    expect(store.post("snapshot/begin", owner)).toEqual({
      ok: false, status: 501, error: "session-state/snapshot/begin is not available in a local run",
    });
  });
});
