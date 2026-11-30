import { tool, type ToolSet } from "ai";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { SYNTHETIC_SESSION_APPROVAL_DENIAL } from "@/shared/tool-approval";
import { bindEvalModelToolApprovals, withModelToolApprovals } from "../model-tool-approvals";

const input = { item: "part-7" };
const oneApproval = { serverId: "parts", tool: "save", arguments: input, action: "approve" };

function fixture() {
  const execute = vi.fn(async () => "saved");
  const tools: ToolSet = {
    save: Object.assign(tool({ inputSchema: z.object({ item: z.string() }), execute }), {
      _serverId: "parts",
      _mcpToolName: "save",
    }),
  };
  const performClientAction = vi.fn<Parameters<typeof withModelToolApprovals>[0]["browser"]["performClientAction"]>().mockResolvedValue(undefined);
  const onDecision = vi.fn();
  return { tools, execute, performClientAction, onDecision };
}

describe("model-selected eval approvals", () => {
  it("waits for the rendered approval and consumes one exact authored decision", async () => {
    const f = fixture();
    const held = Promise.withResolvers<void>();
    f.performClientAction.mockImplementationOnce(() => held.promise);
    await withModelToolApprovals({
      rules: [oneApproval], selectedServerIds: ["parts"], requireToolApproval: true,
      browser: f, onDecision: f.onDecision,
    }, async () => {
      const execute = bindEvalModelToolApprovals(f.tools, 0).save.execute!;
      const pending = execute(input, { toolCallId: "first", messages: [] });
      expect(f.performClientAction).toHaveBeenCalledWith(
        expect.objectContaining({ expected: true }), undefined,
      );
      expect(f.execute).not.toHaveBeenCalled();
      held.resolve();
      expect(await pending).toBe("saved");
      expect(await execute(input, { toolCallId: "second", messages: [] })).toMatchObject({ isError: true });
      expect(f.execute).toHaveBeenCalledTimes(1);
      expect(f.onDecision.mock.calls.map(([span]) => span.name)).toEqual([
        "Saved client approval granted", "Saved client approval denied",
      ]);
    });
  });

  it("denies ambiguous rules, different arguments and a failed submission", async () => {
    const deny = { isError: true, content: [{ type: "text", text: SYNTHETIC_SESSION_APPROVAL_DENIAL }] };
    for (const example of [
      { rules: [oneApproval, oneApproval], input },
      { rules: [oneApproval], input: { item: "different" } },
      { rules: [oneApproval], input, fail: true },
    ]) {
      const f = fixture();
      if (example.fail) f.performClientAction.mockRejectedValueOnce(new Error("Expired"));
      await withModelToolApprovals({
        rules: example.rules, selectedServerIds: ["parts"], requireToolApproval: true, browser: f,
      }, async () => {
        const execute = bindEvalModelToolApprovals(f.tools, 0).save.execute!;
        expect(await execute(example.input, { toolCallId: "call", messages: [] })).toEqual(deny);
        expect(f.execute).not.toHaveBeenCalled();
      });
    }
  });
});
