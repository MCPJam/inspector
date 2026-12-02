import { describe, expect, it, vi } from "vitest";
import { HarnessTurnEvidenceCollector } from "../../turn-result.js";
import { finalizeManagedScopeStepUp, nativeScopeStepUpHandoff, scopeStepUpVisibleHistory } from "../scope-step-up-handoff.js";
import { DEMOTED_SYSTEM_MESSAGE_LABEL } from "../../history-provenance.js";

const event = { continuationId: "operation-1", toolCallId: "orders-1" };
const marker = { type: "mcpjam-scope-step-up-handoff", ...event };

function setup(input: { unfinished?: boolean; mixed?: boolean; otherApproval?: boolean; lostCommit?: boolean }) {
  const evidence = new HarnessTurnEvidenceCollector();
  evidence.markScopeStepUpAuthorityPersisted();
  const snapshot = { pendingToolApprovals: input.otherApproval ? [{ approvalId: "a", toolCallId: "other" }] : [] };
  const suspend = vi.fn(async () => snapshot);
  const capture = vi.fn((state?: typeof snapshot) => evidence.capture(state, {
    observedToolCallIds: input.mixed ? ["orders-1", "second-write"] : ["orders-1"],
    suspendedScopeToolCallId: "orders-1", pendingScopeChallenge: true,
    sdkHasUnfinishedTurn: Boolean(input.unfinished), localStateCommitted: false,
  }));
  const commit = vi.fn(async () => !input.lostCommit);
  const destroy = vi.fn(async () => {});
  return { suspend, capture, commit, destroy, snapshot, run: () => finalizeManagedScopeStepUp({
    event, ...(input.unfinished ? { suspend } : {}), capture, commit, destroy,
  }) };
}

describe("native OAuth handoff", () => {
  it.each([true, false])("retires the vendor session before committing its operation (unfinished=%s)", async (unfinished) => {
    const h = setup({ unfinished });
    await h.run();
    expect(h.suspend).toHaveBeenCalledTimes(unfinished ? 1 : 0);
    expect(h.capture).toHaveBeenCalledWith(unfinished ? h.snapshot : undefined);
    expect(h.commit).toHaveBeenCalledWith(unfinished ? h.snapshot : undefined, marker);
    expect(h.destroy.mock.invocationCallOrder[0]).toBeLessThan(h.commit.mock.invocationCallOrder[0]!);
  });
  it.each([{ unfinished: true, otherApproval: true }, { mixed: true }, { unfinished: true, mixed: true }])(
    "withholds the operation when another native action is pending", async (input) => {
      const h = setup(input);
      await expect(h.run()).rejects.toThrow();
      expect(h.commit).not.toHaveBeenCalled();
      expect(h.destroy).toHaveBeenCalledOnce();
    },
  );
  it("requires a matched success for prior work and an undispatched challenged call", () => {
    const evidence = new HarnessTurnEvidenceCollector();
    evidence.markScopeStepUpAuthorityPersisted();
    const capture = (ids: string[], unboundApprovedAction = false) => evidence.capture(undefined, {
      observedToolCallIds: ids, suspendedScopeToolCallId: event.toolCallId, pendingScopeChallenge: true,
      sdkHasUnfinishedTurn: false, localStateCommitted: false, unboundApprovedAction,
    });
    const observed = ["lookup", event.toolCallId];
    evidence.recordToolExecution("lookup", false, true);
    expect(nativeScopeStepUpHandoff(event, capture(observed))).toBeUndefined();
    evidence.recordToolExecution("lookup", false, false);
    expect(nativeScopeStepUpHandoff(event, capture(observed))).toEqual(marker);
    expect(nativeScopeStepUpHandoff(event, capture([event.toolCallId]))).toBeUndefined();
    expect(nativeScopeStepUpHandoff(event, capture(observed, true))).toBeUndefined();
    evidence.recordToolExecution(event.toolCallId, false, false);
    expect(nativeScopeStepUpHandoff(event, capture(observed))).toBeUndefined();
  });
  it("withholds the operation when the lease commit lost its race", async () => {
    const h = setup({ lostCommit: true });
    await expect(h.run()).rejects.toThrow();
    expect(h.commit).toHaveBeenCalledOnce();
  });
});

it("copies visible conversation text anchored to the settled tool, excluding all tool data and hidden parts", () => {
  const text = (value: string) => ({ type: "text", text: value });
  const messages = [
    { role: "system", parts: [text("system-secret")] },
    { role: "user", parts: [text(DEMOTED_SYSTEM_MESSAGE_LABEL), text("demoted-secret")] },
    { role: "user", id: "model-context-4", parts: [text("hidden-secret")] },
    { role: "user", parts: [text("Find my order")] },
    { role: "assistant", parts: [
      { type: "tool-orders", toolCallId: "orders-1", input: "input-secret", output: "output-secret" },
      { type: "reasoning", text: "reasoning-secret" }, { type: "file", url: "file-secret" },
      text("Your receipt is 42"),
    ] },
    { role: "user", parts: [text("What's the receipt?")] },
  ];
  const history = scopeStepUpVisibleHistory(messages, "orders-1");
  expect(history).toContain("Find my order");
  expect(history).toContain("Your receipt is 42");
  expect(history).not.toContain("secret");
  expect(history).not.toContain("What's the receipt?");
  expect(scopeStepUpVisibleHistory(messages, "other")).toBeUndefined();
});
