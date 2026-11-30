import { tool, type ToolSet } from "ai";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { SYNTHETIC_SESSION_APPROVAL_DENIAL } from "@/shared/tool-approval";
import { createClientDecisionLog } from "../client-decisions";
import {
  bindEvalModelToolApprovals,
  InvalidModelToolApprovalsError,
  withModelToolApprovals,
} from "../model-tool-approvals";

const DENIED = { isError: true, content: [{ type: "text", text: SYNTHETIC_SESSION_APPROVAL_DENIAL }] };

function fixture() {
  const execute = vi.fn(async () => "saved");
  const tools: ToolSet = {
    save: Object.assign(
      tool({ inputSchema: z.object({ item: z.string(), qty: z.number().optional() }), execute }),
      { _serverId: "srv-1" },
    ),
  };
  const performClientAction = vi
    .fn<Parameters<typeof withModelToolApprovals>[0]["browser"]["performClientAction"]>()
    .mockResolvedValue(undefined);
  const onDecision = vi.fn();
  const decisions = createClientDecisionLog();
  return { tools, execute, performClientAction, onDecision, decisions };
}

/** One iteration: runs each call through the rules and returns what each one got. */
async function iteration(
  f: ReturnType<typeof fixture>,
  rules: unknown,
  calls: Array<Record<string, unknown>>,
) {
  return withModelToolApprovals({
    rules,
    selectedServerIds: ["srv-1"],
    serverName: (id) => (id === "srv-1" ? "parts" : undefined),
    requireToolApproval: true,
    browser: f,
    onDecision: f.onDecision,
    decisions: f.decisions,
  }, async () => {
    const execute = bindEvalModelToolApprovals(f.tools, 0).save.execute!;
    const results: unknown[] = [];
    for (const [index, input] of calls.entries()) {
      results.push(await execute(input, { toolCallId: `call-${index}`, messages: [], context: {} }));
    }
    return results;
  });
}

describe("approval rules by tool", () => {
  it("lets the first rule that fits decide, by exact tool, the suite's server name and partial arguments", async () => {
    const f = fixture();
    const results = await iteration(f, [
      { server: "other", tool: "save", action: "deny" },
      { tool: "save_all", action: "deny" },
      { server: "parts", tool: "save", arguments: { item: "part-7" }, action: "approve" },
      { tool: "save", action: "deny" },
    ], [{ item: "part-7", qty: 2 }, { item: "part-8" }]);

    expect(results).toEqual(["saved", DENIED]);
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(f.performClientAction.mock.calls.map(([action]) => action.expected)).toEqual([true, false]);
    expect(f.decisions.decisions).toEqual([
      { kind: "approval", server: "parts", tool: "save", outcome: "approved" },
      // A rule denied it: the recording covered the call, so it is not marked.
      { kind: "approval", server: "parts", tool: "save", outcome: "denied" },
    ]);
  });

  it("denies a call no rule fits and marks it off the recording", async () => {
    const f = fixture();
    const results = await iteration(f, [
      { tool: "Save", action: "approve" },
      { server: "parts", tool: "save", arguments: { item: "part-9" }, action: "approve" },
    ], [{ item: "part-7" }]);

    expect(results).toEqual([DENIED]);
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.decisions.decisions).toEqual([
      { kind: "approval", server: "parts", tool: "save", outcome: "denied", offRecording: true },
    ]);
    // The trace says why the run left its recording here.
    expect(f.onDecision.mock.calls.map(([span]) => span.name)).toEqual([
      "Saved client approval denied, no rule fits this call",
    ]);
  });

  it("caps a rule at `times` calls in one iteration and starts again in the next", async () => {
    const f = fixture();
    const rules = [{ tool: "save", action: "approve", times: 1 }];
    expect(await iteration(f, rules, [{ item: "a" }, { item: "b" }])).toEqual(["saved", DENIED]);
    expect(f.decisions.decisions.map((d) => d.kind === "approval" && [d.outcome, d.offRecording]))
      .toEqual([["approved", undefined], ["denied", true]]);

    expect(await iteration(fixture(), rules, [{ item: "c" }])).toEqual(["saved"]);
  });

  it("waits for the rendered approval, and denies when the card can't be answered", async () => {
    const f = fixture();
    const held = Promise.withResolvers<void>();
    f.performClientAction.mockImplementationOnce(() => held.promise);
    f.performClientAction.mockRejectedValueOnce(new Error("Expired"));
    const run = iteration(f, [{ tool: "save", action: "approve" }], [{ item: "a" }, { item: "b" }]);
    await vi.waitFor(() => expect(f.performClientAction).toHaveBeenCalledTimes(1));
    expect(f.execute).not.toHaveBeenCalled();
    held.resolve();
    expect(await run).toEqual(["saved", DENIED]);
    expect(f.onDecision.mock.calls.map(([span]) => [span.name, span.status])).toEqual([
      ["Saved client approval granted", "ok"],
      ["Saved client approval denied", "error"],
    ]);
  });

  it("refuses rules in the old exact-argument shape, and leaves tools alone when the case has none", async () => {
    const f = fixture();
    expect(() => withModelToolApprovals({
      rules: [{ serverId: "srv-1", tool: "save", arguments: {}, action: "approve" }],
      selectedServerIds: ["srv-1"],
      serverName: () => "parts",
      requireToolApproval: true,
      browser: f,
    }, () => undefined)).toThrow(InvalidModelToolApprovalsError);

    await withModelToolApprovals({
      rules: undefined,
      selectedServerIds: ["srv-1"],
      serverName: () => "parts",
      requireToolApproval: true,
      browser: f,
    }, async () => {
      expect(bindEvalModelToolApprovals(f.tools, 0)).toBe(f.tools);
    });
  });
  it("asks for a tool a rule names even when the client doesn't ask, and leaves other tools alone", async () => {
    const f = fixture();
    const run = (rules: unknown) => withModelToolApprovals({
      rules, selectedServerIds: ["srv-1"], serverName: () => "parts", requireToolApproval: false, browser: f,
      decisions: f.decisions,
    }, async () => bindEvalModelToolApprovals(f.tools, 0).save.execute!({ item: "bolt" }, { toolCallId: "call-0", messages: [] }));

    // The recording approved `save`, so the run asks and the rule approves it.
    expect(await run([{ tool: "save", server: "parts", action: "approve" }])).toBe("saved");
    expect(f.performClientAction).toHaveBeenCalledOnce();
    expect(f.decisions.decisions).toEqual([expect.objectContaining({ kind: "approval", tool: "save", outcome: "approved" })]);
    // A rule for another tool, or the same tool on another server, doesn't make `save` ask.
    f.performClientAction.mockClear();
    expect(await run([{ tool: "load", action: "approve" }])).toBe("saved");
    expect(await run([{ tool: "save", server: "other", action: "approve" }])).toBe("saved");
    expect(f.performClientAction).not.toHaveBeenCalled();
  });
});
