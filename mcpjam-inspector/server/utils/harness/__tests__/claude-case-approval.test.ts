import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { createHostedClaudeCodeHarness } from "../claude-code-typed-errors.js";

describe("hosted Claude native case approvals", () => {
  it("uses the pinned bridge's permission callback only for the authored tool", async () => {
    const recipe = await createHostedClaudeCodeHarness().getBootstrap?.();
    const source = recipe?.files.find(({ path }) => path.endsWith("/bridge.mjs"))?.content;
    const create = source?.match(/^function createPermissionOptions\(input\) \{[\s\S]*?^\}/m)?.[0];
    if (!create) throw new Error("Missing Claude bridge permission options");
    const requestToolApproval = vi.fn()
      .mockResolvedValueOnce({ approved: false, reason: "Authored denial" })
      .mockResolvedValueOnce({ approved: true });
    const emit = vi.fn();
    const context = runInNewContext(`${create}
      createPermissionOptions({
        start: { permissionMode: "allow-all", env },
        inactiveNativeTools: [],
        nativeToolCallNames: new Map(),
        approvalRequestedToolUseIds: new Set(),
        emittedToolCallIds: new Set(),
        turn: { requestToolApproval },
        emit,
        markWaitingOnHostInput() {},
        clearWaitingOnHostInput() {},
      });`, {
      env: { MCPJAM_CASE_APPROVAL_TOOLS: JSON.stringify(["mcp__fixture__create_item"]) },
      createPermissionSettings: () => undefined,
      nativeToolRequiresApproval: () => false,
      toCommonName: (name: string) => name,
      isExternalMcpTool: () => true,
      requestToolApproval,
      emit,
    });
    expect(context).toMatchObject({
      permissionMode: "default",
      allowDangerouslySkipPermissions: false,
      settings: { permissions: { ask: ["mcp__fixture__create_item"] } },
    });
    await expect(context.canUseTool("mcp__fixture__read", {}, { toolUseID: "read" }))
      .resolves.toMatchObject({ behavior: "allow" });
    expect(requestToolApproval).not.toHaveBeenCalled();
    await expect(context.canUseTool("mcp__fixture__create_item", {}, { toolUseID: "denied" }))
      .resolves.toMatchObject({ behavior: "deny", message: "Authored denial" });
    await expect(context.canUseTool("mcp__fixture__create_item", {}, { toolUseID: "control" }))
      .resolves.toMatchObject({ behavior: "allow" });
    expect(requestToolApproval.mock.calls).toEqual([["denied"], ["control"]]);
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({
      type: "tool-approval-request", approvalId: "denied",
    }));
  });
});
