import { describe, expect, it, vi } from "vitest";
import { jsonSchema, type ToolSet } from "ai";
import { personaDeniedCallResult } from "@/shared/tool-approval";
import { evalTraceSpanZ, type EvalTraceSpan } from "@/shared/eval-trace";
import { wrapBackendToolsForTrace } from "../../evals/eval-trace-capture.js";
import type { ScriptedClientAction } from "../../../utils/browser-harness/drive-client-control";
import {
  createPersonaWidgetToolCallPolicy,
  createPersonaClientDriver,
  withPersonaToolApprovals,
} from "../persona-client-driver.js";

const question = {
  requestId: "rpc-1",
  serverId: "fixture",
  message: "Choose a size",
  schema: {
    type: "object",
    required: ["size"],
    properties: { size: { type: "string", enum: ["small"] } },
  },
} as const;

describe("goal-run client actions", () => {
  it.each([
    { response: '{"action":"deny"}', expected: { clientRefused: true }, absent: "clientDenial" },
    { response: "{}", expected: { clientDenial: "refused" }, absent: "clientRefused" },
  ])("records trusted refusal attribution when the persona answers $response", async ({
    response, expected, absent,
  }) => {
    const execute = vi.fn();
    const signal = new AbortController().signal;
    const driver = createPersonaClientDriver({ choose: async () => response, turnSignal: () => signal });
    const tools = withPersonaToolApprovals({
      work: { inputSchema: jsonSchema({ type: "object" }), _serverId: "fixture",
        needsApproval: true, execute },
    } satisfies ToolSet, ["fixture"], driver);
    const spans: EvalTraceSpan[] = [];
    const traced = wrapBackendToolsForTrace(tools, {
      runStartedAt: Date.now(), promptIndex: 0, stepIndex: 0, spans,
    });
    await traced.work.execute?.({}, { toolCallId: "blocked", messages: [] });

    expect(execute).not.toHaveBeenCalled();
    const span = spans.find((span) => span.category === "tool");
    expect(span).toMatchObject({ status: "error", toolCallId: "blocked", ...expected });
    expect(span).not.toHaveProperty(absent);
    expect(evalTraceSpanZ.parse(span)).toMatchObject(expected);
  });

  it("validates form answers and records ordered receipts without the values", async () => {
    const signal = new AbortController().signal;
    const choose = vi
      .fn()
      .mockResolvedValueOnce('{"action":"accept","content":{"size":"large"}}')
      .mockResolvedValueOnce('```json\n{"action":"accept","content":{"size":"small"}}\n```');
    const driver = createPersonaClientDriver({
      choose,
      turnSignal: () => signal,
    });
    expect(await driver.elicitationCallback(question)).toEqual({
      action: "decline",
    });
    expect(await driver.elicitationCallback(question)).toEqual({
      action: "accept",
      content: { size: "small" },
    });
    const receipts = driver.takeReceipts();
    expect(receipts).toEqual([
      expect.objectContaining({
        actor: "persona",
        kind: "question",
        order: 0,
        outcome: "invalid",
      }),
      expect.objectContaining({
        actor: "persona",
        kind: "question",
        order: 1,
        outcome: "accepted",
      }),
    ]);
    expect(receipts[0].id).not.toBe(receipts[1].id);
    expect(JSON.stringify(receipts)).not.toContain("small");
    expect(driver.takeReceipts()).toEqual([]);
  });

  it("shows the persona the arguments and denies calls with redacted inputs", async () => {
    const choose = vi.fn().mockResolvedValue('{"action":"approve"}');
    const driver = createPersonaClientDriver({
      choose,
      turnSignal: () => new AbortController().signal,
    });
    expect(await driver.approve("delete", "files", "call-1", undefined, { path: "/tmp/one" }))
      .toBe(true);
    expect(choose).toHaveBeenCalledWith(
      { kind: "approval", tool: "delete", arguments: { path: "/tmp/one" } },
      expect.any(AbortSignal),
    );
    expect(await driver.approve("delete", "files", "call-2", undefined, {
      access_token: "a-sensitive-value",
    })).toBe(false);
    expect(choose).toHaveBeenCalledTimes(1);
    expect(driver.deniedByPersona("call-2")).toBe(false);
  });

  it("declines URL mode and expires a slow answer without accepting late data", async () => {
    const controller = new AbortController();
    let finish!: (reply: string) => void;
    const choose = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const driver = createPersonaClientDriver({
      choose,
      turnSignal: () => controller.signal,
    });
    expect(
      await driver.elicitationCallback({ ...question, mode: "url" }),
    ).toEqual({
      action: "decline",
    });
    expect(choose).not.toHaveBeenCalled();
    const pending = driver.elicitationCallback(question);
    controller.abort();
    await expect(pending).resolves.toEqual({ action: "decline" });
    finish('{"action":"accept","content":{"size":"small"}}');
    expect(driver.takeReceipts().map(({ outcome }) => outcome)).toEqual([
      "unsupported",
      "expired",
    ]);
  });

  it("expires an unanswered approval after 30 seconds without attributing a denial", async () => {
    const timeout = new AbortController();
    const deadline = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(timeout.signal);
    try {
      const driver = createPersonaClientDriver({
        choose: () => new Promise<string>(() => {}),
        turnSignal: () => new AbortController().signal,
      });
      const pending = driver.approve("lookup", "fixture", "slow");
      expect(deadline).toHaveBeenCalledWith(30_000);
      timeout.abort();
      await expect(pending).resolves.toBe(false);
      expect(driver.deniedByPersona("slow")).toBe(false);
      expect(driver.takeReceipts()).toMatchObject([{ outcome: "expired" }]);
    } finally {
      deadline.mockRestore();
    }
  });

  it("presents a task's input as the task's own, and a call's question as its own", async () => {
    const signal = new AbortController().signal;
    const present = vi.fn(async (_action: ScriptedClientAction) => {});
    const driver = createPersonaClientDriver({
      choose: async () => '{"action":"accept","content":{"size":"small"}}',
      turnSignal: () => signal,
      present,
    });
    const params = { message: question.message, requestedSchema: question.schema };
    await expect(
      driver.taskHandlers.elicitation?.(params, { serverId: "fixture", taskId: "task-1", inputKey: "size" }),
    ).resolves.toEqual({ action: "accept", content: { size: "small" } });
    await driver.elicitationCallback(question);
    expect(present.mock.calls.map(([action]) => action.control)).toEqual([
      expect.objectContaining({ kind: "question", task: true }),
      expect.not.objectContaining({ task: true }),
    ]);
  });

  it("declines if the turn expires while a decision is being presented", async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const presentation = Promise.withResolvers<void>();
    const driver = createPersonaClientDriver({
      choose: async () => '{"action":"accept","content":{"size":"small"}}',
      turnSignal: () => controller.signal,
      present: async () => {
        started.resolve();
        return presentation.promise;
      },
    });
    const pending = driver.elicitationCallback(question);
    await started.promise;
    try {
      controller.abort();
      await expect(pending).resolves.toEqual({ action: "decline" });
      expect(driver.takeReceipts()).toMatchObject([{ outcome: "expired" }]);
    } finally {
      presentation.resolve();
    }
  });

  it("executes an approved scoped MCP call once, blocks denial, and preserves other gates", async () => {
    const execute = vi.fn(async () => ({
      content: [{ type: "text", text: "done" }],
    }));
    const choose = vi
      .fn()
      .mockResolvedValueOnce('{"action":"deny"}')
      .mockResolvedValueOnce('{"action":"approve"}');
    const signal = new AbortController().signal;
    const driver = createPersonaClientDriver({
      choose,
      turnSignal: () => signal,
    });
    const scoped = {
      inputSchema: jsonSchema({ type: "object" }),
      _serverId: "fixture",
      _mcpToolName: "raw_tool_name",
      needsApproval: true,
      execute,
    };
    const native = { inputSchema: jsonSchema({ type: "object" }), needsApproval: true, execute };
    const policyGated = { ...scoped, needsApproval: () => true };
    const elsewhere = { ...scoped, _serverId: "other" };
    const tools = withPersonaToolApprovals(
      {
        work: scoped,
        native,
        policyGated,
        elsewhere,
      } satisfies ToolSet,
      ["fixture"],
      driver,
    );
    const options = { toolCallId: "tool-1", messages: [], abortSignal: signal };
    expect(await tools.work.execute?.({}, options)).toEqual(
      personaDeniedCallResult(),
    );
    expect(driver.deniedByPersona("tool-1")).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    await tools.work.execute?.({}, { ...options, toolCallId: "tool-2" });
    await tools.work.execute?.({}, { ...options, toolCallId: "tool-2" });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(tools.native).toBe(native);
    expect(tools.elsewhere.needsApproval).toBe(true);
    expect(tools.policyGated.needsApproval).toBe(policyGated.needsApproval);
    expect(driver.takeReceipts()).toMatchObject([
      { outcome: "denied", toolName: "raw_tool_name", invocationId: "tool-1" },
      { outcome: "approved", toolName: "raw_tool_name", invocationId: "tool-2" },
    ]);
  });

  it.each([true, false])("keeps mounted-app approvals with widget blocking %s", async (blockModelOnlyCalls) => {
    const manager = {
      listTools: vi.fn(async () => ({
        tools: [{
          name: "effectful",
          inputSchema: { type: "object" as const },
          _meta: { ui: { visibility: [blockModelOnlyCalls ? "app" : "model"] } },
        }],
      })),
    };
    const signal = new AbortController().signal;
    const deniedDriver = createPersonaClientDriver({
      choose: async () => '{"action":"deny"}',
      turnSignal: () => signal,
    });
    const denied = createPersonaWidgetToolCallPolicy({
      manager,
      selectedServerIds: ["fixture"],
      driver: deniedDriver,
      blockModelOnlyCalls,
      requireToolApproval: true,
      turnSignal: () => signal,
    });
    const dispatch = vi.fn(async () => ({ content: [{ type: "text", text: "done" }] }));

    await expect(
      denied("fixture", "effectful", { value: 1 }, dispatch, () => false),
    ).resolves.toMatchObject({ isError: true });
    expect(dispatch).not.toHaveBeenCalled();
    expect(deniedDriver.takeReceipts()).toMatchObject([{ kind: "approval", outcome: "denied" }]);

    const unanswered = createPersonaWidgetToolCallPolicy({
      manager,
      blockModelOnlyCalls,
      selectedServerIds: ["fixture"],
      requireToolApproval: true,
    });
    await expect(
      unanswered("fixture", "effectful", { value: 1 }, dispatch, () => false),
    ).resolves.toMatchObject({ isError: true });
    expect(dispatch).not.toHaveBeenCalled();

    const allowed = createPersonaWidgetToolCallPolicy({
      manager,
      blockModelOnlyCalls,
      selectedServerIds: ["fixture"],
      requireToolApproval: false,
    });
    await allowed("fixture", "effectful", { value: 1 }, dispatch, () => true);
    expect(dispatch).toHaveBeenCalledTimes(1);

    await allowed("other", "effectful", { value: 1 }, dispatch);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("does not dispatch a mounted action if its view changes while approval is pending", async () => {
    const manager = {
      listTools: vi.fn(async () => ({
        tools: [{ name: "effectful", inputSchema: { type: "object" as const } }],
      })),
    };
    const signal = new AbortController().signal;
    let notifyApprovalStarted!: () => void;
    const approvalStarted = new Promise<void>((resolve) => {
      notifyApprovalStarted = resolve;
    });
    let releaseApproval!: (response: string) => void;
    const heldApproval = new Promise<string>((resolve) => {
      releaseApproval = resolve;
    });
    const driver = createPersonaClientDriver({
      choose: async () => {
        notifyApprovalStarted();
        return heldApproval;
      },
      turnSignal: () => signal,
    });
    const policy = createPersonaWidgetToolCallPolicy({
      manager,
      selectedServerIds: ["fixture"],
      driver,
      requireToolApproval: true,
      turnSignal: () => signal,
    });
    const dispatch = vi.fn(async () => ({ content: [{ type: "text", text: "done" }] }));
    let activeView = "app-a";
    const pending = policy(
      "fixture",
      "effectful",
      { value: 1 },
      dispatch,
      () => activeView === "app-a",
    );

    await approvalStarted;
    activeView = "app-b";
    releaseApproval('{"action":"approve"}');
    await expect(pending).resolves.toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Couldn't run this App action because its view is no longer active. Select the App again and retry." }],
    });

    expect(activeView).toBe("app-b");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("does not attach a widget's same-name question to an active model invocation", async () => {
    const driver = createPersonaClientDriver({
      choose: async () => '{"action":"decline"}',
      turnSignal: () => new AbortController().signal,
    });
    const call = { serverId: "fixture", toolName: "open_form" };
    const question = { requestId: "ask", serverId: "fixture", message: "Continue?", schema: {} };
    await driver.withInvocation({ ...call, id: "opening" }, async () => {
      await driver.elicitationCallback(question);
      await driver.withInvocation(call, () => driver.elicitationCallback(question));
    });
    const [opening, widget] = driver.takeReceipts();
    expect(opening).toMatchObject({ invocationId: "opening", toolName: "open_form" });
    expect(widget).toMatchObject({ toolName: "open_form", kind: "question" });
    expect(widget?.invocationId).toBeUndefined();
  });
});
