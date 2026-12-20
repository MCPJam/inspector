import { tool, type ToolSet } from "ai";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AgentStep } from "@mcpjam/sdk/contract";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import { CLIENT_DENIAL_MARKER } from "@/shared/tool-approval";
import type { PersonaAppControl } from "../../../../utils/browser-harness/app-controls";
import { createInputAnswerResolver } from "../../input-answers";
import { bindEvalModelToolApprovals, withModelToolApprovals } from "../../model-tool-approvals";
import { activeAgentStepDecider } from "../decisions";
import { runAgentStep, type AgentStepBrowser, type AgentStepRun } from "../driver";
import type { AgentStepModel, AgentStepModelRequest } from "../model";

const control = (role: string, name: string): PersonaAppControl => ({ toolCallId: "tc-1", role, name });
const SELECT = control("button", "Select LA2045 $120");
const PASSWORD = control("textbox", "Password");

function browserWith(overrides: Partial<AgentStepBrowser> = {}) {
  return {
    listAppControls: vi.fn<AgentStepBrowser["listAppControls"]>().mockResolvedValue([SELECT, PASSWORD]),
    readAppText: vi.fn<AgentStepBrowser["readAppText"]>().mockResolvedValue("- text: LA2045 · $412"),
    clickPersonaAppControl: vi.fn<AgentStepBrowser["clickPersonaAppControl"]>().mockResolvedValue({ ok: true }),
    typeInAppControl: vi.fn<AgentStepBrowser["typeInAppControl"]>().mockResolvedValue({ ok: true }),
    protectSecrets: vi.fn<AgentStepBrowser["protectSecrets"]>(),
    scrubSecrets: vi.fn<AgentStepBrowser["scrubSecrets"]>((text) => text),
    runAppToolCallsIn: vi.fn<AgentStepBrowser["runAppToolCallsIn"]>(),
    ...overrides,
  };
}

/** A model that answers each call with the next reply, recording what it read. */
function scriptedModel(replies: Array<string | ((request: AgentStepModelRequest) => string)>) {
  const requests: AgentStepModelRequest[] = [];
  const model = vi.fn<AgentStepModel>(async (request) => {
    requests.push(request);
    const next = replies.shift();
    if (next === undefined) throw new Error("the test model ran out of replies");
    return {
      text: typeof next === "function" ? next(request) : next,
      usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
    };
  });
  return { model, requests };
}

function step(overrides: Partial<AgentStep> = {}): AgentStep {
  return { id: "agent-1", kind: "agent", instruction: "Pick the cheapest flight", ...overrides };
}

function run(overrides: Partial<AgentStepRun> & Pick<AgentStepRun, "model">) {
  const spans: EvalTraceSpan[] = [];
  const browser = browserWith();
  return {
    spans,
    browser,
    args: { step: step(), turnOrdinal: 0, browser, now: () => 0, onSpan: (span: EvalTraceSpan) => spans.push(span), ...overrides },
  };
}

describe("agent step driver", () => {
  it("carries out the instruction in N actions and traces each one under the step", async () => {
    const { model } = scriptedModel([
      '{"action":"click","target":1}',
      '```json\n{"action":"type","target":2,"text":"window seat"}\n```',
      '{"action":"finish","summary":"Picked LA2045"}',
    ]);
    const afterAction = vi.fn().mockResolvedValue(false);
    const { args, browser, spans } = run({ model, afterAction });

    const result = await runAgentStep(args);

    expect(result.failure).toBeUndefined();
    expect(result.usage).toEqual({ inputTokens: 30, outputTokens: 6, totalTokens: 36 });
    expect(browser.clickPersonaAppControl).toHaveBeenCalledWith(SELECT, expect.any(AbortSignal));
    expect(browser.typeInAppControl).toHaveBeenCalledWith(PASSWORD, "window seat", "window seat", expect.any(AbortSignal));
    expect(afterAction).toHaveBeenCalledTimes(2);
    expect(spans.map((span) => [span.name, span.status, span.authoredStepId])).toEqual([
      ['Agent step clicked button "Select LA2045 $120"', "ok", "agent-1"],
      ['Agent step typed "window seat" into textbox "Password"', "ok", "agent-1"],
      ["Agent step finished: Picked LA2045", "ok", "agent-1"],
    ]);
    expect(model.mock.calls[0]![0].system).toContain("Your instruction: Pick the cheapest flight");
    expect(model.mock.calls[2]![0].prompt).toContain('1. clicked button "Select LA2045 $120": done');
  });

  it("fails when the agent uses all its actions, and says so", async () => {
    const { model } = scriptedModel(Array(3).fill('{"action":"click","target":1}'));
    const { args, browser } = run({ model, step: step({ maxActions: 2 }) });

    const result = await runAgentStep(args);

    expect(result.failure).toBe("The agent step used all 2 actions without finishing its instruction.");
    expect(browser.clickPersonaAppControl).toHaveBeenCalledTimes(2);
  });

  it("counts a reply that is not an action against the budget", async () => {
    const { model, requests } = scriptedModel(["I will click Select.", '{"action":"finish","summary":""}']);
    const { args, spans } = run({ model, step: step({ maxActions: 2 }) });

    expect((await runAgentStep(args)).failure).toBeUndefined();
    expect(requests[1]!.prompt).toContain("replied with something other than one JSON action");
    expect(requests[1]!.prompt).toContain("Actions left: 1.");
    expect(spans[0]).toMatchObject({ name: "Agent step reply was not an action", status: "error" });
  });

  it("stops repeated App approvals at the step deadline, not a reply count", async () => {
    const { model } = scriptedModel([
      '{"action":"click","target":1}',
      ...Array(70).fill('{"action":"approve"}'),
    ]);
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
    const choose = model.getMockImplementation()!;
    model.mockImplementation(request => {
      if (model.mock.calls.length <= 71) return choose(request);
      deadline.abort();
      return Promise.reject(request.signal.reason);
    });
    let approved = 0;
    const browser = browserWith({
      clickPersonaAppControl: async () => {
        const agent = activeAgentStepDecider()!;
        while (await agent.approve({
          serverId: "fixture", toolName: "lookup", invocationId: String(approved), input: {},
        })) approved++;
        return { ok: true };
      },
    });
    const { args } = run({ model, browser, step: step({ timeoutMs: 500, canApprove: true }) });
    try {
      const result = await runAgentStep(args);
      expect(timeout).toHaveBeenNthCalledWith(1, 500);
      expect(approved).toBe(70);
      expect(result.failure).toContain("ran out of time");
      expect(model.mock.calls.at(-1)![0].signal.aborted).toBe(true);
    } finally {
      timeout.mockRestore();
    }
  });

  it("fails when the agent runs out of time, and says so", async () => {
    const model = vi.fn<AgentStepModel>((request) => new Promise((_, reject) => {
      request.signal.addEventListener("abort", () => reject(request.signal.reason));
    }));
    const { args } = run({ model, step: step({ timeoutMs: 20 }) });

    const result = await runAgentStep(args);

    expect(result.failure).toBe("The agent step ran out of time after 0.02 s without finishing its instruction.");
    expect(model.mock.calls[0]![0].signal.aborted).toBe(true);
  });

  it("keeps the app tool calls of an action the deadline passed during, then fails out of time", async () => {
    const { model } = scriptedModel(['{"action":"click","target":1}']);
    const afterAction = vi.fn().mockResolvedValue(false);
    const held = { name: "hold_seat", args: {}, ok: true, elapsedMs: 90 };
    const note = 'The click on "Select LA2045 $120" made app tool call "search_flights", still running after 95 ms';
    const click = vi.fn<AgentStepBrowser["clickPersonaAppControl"]>(
      () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, widgetToolCalls: [held], traceNote: note }), 100)),
    );
    const browser = browserWith({ clickPersonaAppControl: click });
    const { args, spans } = run({ model, afterAction, browser, step: step({ timeoutMs: 50 }) });

    const result = await runAgentStep(args);

    expect(result.failure).toBe("The agent step ran out of time after 0.05 s without finishing its instruction.");
    expect(result.appToolCalls).toEqual([held]);
    // The action was told the step's deadline, so it stopped waiting for the app's calls there.
    expect(click.mock.calls[0]![1]?.aborted).toBe(true);
    expect(spans.map((span) => span.name)).toEqual(['Agent step clicked button "Select LA2045 $120"', note]);
    expect(afterAction).not.toHaveBeenCalled();
  });

  it("fails with the agent's reason when it gives up", async () => {
    const { model } = scriptedModel(['{"action":"give_up","reason":"No flight is listed."}']);
    const { args, spans } = run({ model });

    expect((await runAgentStep(args)).failure).toBe("The agent gave up: No flight is listed.");
    expect(spans[0]).toMatchObject({ name: "Agent step gave up: No flight is listed.", status: "error" });
  });

  it("fails closed when the app is not showing or the run has no model", async () => {
    const { model } = scriptedModel([]);
    const missing = run({ model, step: step({ toolName: "search_flights" }) });
    missing.args.browser.listAppControls.mockResolvedValue(null);
    expect((await runAgentStep(missing.args)).failure).toBe(
      "The app from search_flights isn't showing, so the agent step can't act in it.",
    );
    expect(missing.args.browser.listAppControls).toHaveBeenCalledWith("search_flights");
    expect((await runAgentStep(run({ model: undefined }).args)).failure).toMatch(/no model/);
  });

  it("reports a failed model call apart from a failed step", async () => {
    const model = vi.fn<AgentStepModel>().mockRejectedValue(new Error("provider returned 529"));
    expect(await runAgentStep(run({ model }).args)).toMatchObject({ modelError: "provider returned 529" });
  });

  it("shows the model the app's text with its controls, so it can read what it picks between", async () => {
    const { model, requests } = scriptedModel(['{"action":"finish","summary":"Picked LA2045"}']);
    const { args, browser } = run({ model, step: step({ toolName: "search_flights" }) });

    expect((await runAgentStep(args)).failure).toBeUndefined();

    expect(browser.readAppText).toHaveBeenCalledWith("search_flights");
    expect(requests[0]!.prompt).toContain("The app's text:\n- text: LA2045 · $412");
    expect(requests[0]!.prompt).toContain('1. button "Select LA2045 $120"');
  });

  it("traces a click the app made no tool call for, without failing the step", async () => {
    const { model } = scriptedModel([
      '{"action":"click","target":1}',
      '{"action":"click","target":1}',
      '{"action":"finish","summary":"Picked LA2045"}',
    ]);
    const { args, browser, spans } = run({ model });
    const note = 'The click on "Select LA2045 $120" made no app tool call within 2050 ms';
    browser.clickPersonaAppControl
      .mockResolvedValueOnce({ ok: true, traceNote: note })
      .mockResolvedValueOnce({ ok: true, widgetToolCalls: [{ name: "select_flight", args: {}, ok: true, elapsedMs: 1 }] });

    expect((await runAgentStep(args)).failure).toBeUndefined();

    expect(spans.map((span) => [span.name, span.status, span.authoredStepId])).toEqual([
      ['Agent step clicked button "Select LA2045 $120"', "ok", "agent-1"],
      [note, "ok", "agent-1"],
      ['Agent step clicked button "Select LA2045 $120"', "ok", "agent-1"],
      ["Agent step finished: Picked LA2045", "ok", "agent-1"],
    ]);
  });

  describe("secrets", () => {
    const VALUE = "hunter2-correct-horse";
    const instruction = "Sign in with password {{secret:APP_PASSWORD}}";

    it("never shows the model a secret's value and types it only into the field", async () => {
      const { model, requests } = scriptedModel([
        '{"action":"type","target":2,"text":"{{secret:APP_PASSWORD}}"}',
        '{"action":"type","target":2,"text":"{{secret:OTHER_SECRET}}"}',
        '{"action":"finish","summary":"Signed in"}',
      ]);
      const { args, browser, spans } = run({
        model,
        step: step({ instruction }),
        secrets: async (names) => new Map(names.map((name) => [name, VALUE])),
      });
      // The app echoes the value back in a control's name after it is typed.
      browser.listAppControls
        .mockResolvedValueOnce([SELECT, PASSWORD])
        .mockResolvedValue([control("button", `Signed in with ${VALUE}`), PASSWORD]);
      browser.readAppText.mockResolvedValueOnce("").mockResolvedValue(`- text: Welcome back, ${VALUE}`);

      expect((await runAgentStep(args)).failure).toBeUndefined();

      expect(browser.protectSecrets).toHaveBeenCalledExactlyOnceWith([{ name: "APP_PASSWORD", value: VALUE }]);
      expect(browser.typeInAppControl).toHaveBeenCalledExactlyOnceWith(PASSWORD, VALUE, "{{secret:APP_PASSWORD}}", expect.any(AbortSignal));
      const seen = JSON.stringify(requests.map(({ system, prompt }) => ({ system, prompt })));
      expect(seen).not.toContain(VALUE);
      expect(seen).toContain("Signed in with {{secret:APP_PASSWORD}}");
      expect(seen).toContain("Welcome back, {{secret:APP_PASSWORD}}");
      expect(seen).toContain("failed (it names a secret your instruction does not)");
      expect(JSON.stringify(spans)).not.toContain(VALUE);
    });

    it("keeps a value an earlier step typed out of what the model reads, and still clicks the control showing it", async () => {
      const EARLIER = "pin-7d2f9c41";
      const shown = control("button", `Confirm ${EARLIER}`);
      const { model, requests } = scriptedModel([
        '{"action":"click","target":1}',
        '{"action":"give_up","reason":"Confirm pin-7d2f9c41 did nothing"}',
      ]);
      const { args, browser, spans } = run({ model });
      // The session protects the value the case typed before this step ran.
      browser.scrubSecrets.mockImplementation((text) => text.replaceAll(EARLIER, "{{secret:PIN}}"));
      browser.listAppControls.mockResolvedValue([shown]);

      const result = await runAgentStep(args);

      expect(browser.clickPersonaAppControl).toHaveBeenCalledWith(shown, expect.any(AbortSignal));
      const seen = JSON.stringify(requests.map(({ system, prompt }) => ({ system, prompt })));
      expect(requests[0]!.prompt).toContain('1. button "Confirm {{secret:PIN}}"');
      expect(seen).not.toContain(EARLIER);
      expect(JSON.stringify(spans)).not.toContain(EARLIER);
      expect(result.failure).toBe("The agent gave up: Confirm {{secret:PIN}} did nothing");
    });

    it("fails naming the secret when the run can't read project secrets", async () => {
      const { model } = scriptedModel([]);
      const result = await runAgentStep(run({ model, step: step({ instruction }) }).args);
      expect(result.failure).toBe(
        "This run can't read project secrets, so the agent step can't type {{secret:APP_PASSWORD}}. Run the case on MCPJam from a project environment that has APP_PASSWORD.",
      );
      expect(model).not.toHaveBeenCalled();
    });

    it("fails naming a secret the project environment does not have", async () => {
      const { model } = scriptedModel([]);
      const result = await runAgentStep(run({ model, step: step({ instruction }), secrets: async () => new Map() }).args);
      expect(result.failure).toMatch(/^The project environment has no secret named APP_PASSWORD/);
    });
  });

  describe("questions and approvals while the step runs", () => {
    const decide = (decision: string, action = '{"action":"click","target":1}') =>
      (request: AgentStepModelRequest) => request.prompt.startsWith("Decide") ? decision : action;

    function approvalFixture() {
      const execute = vi.fn(async () => "booked");
      const tools: ToolSet = {
        book: Object.assign(tool({ inputSchema: z.object({ seat: z.string() }), execute }), { _serverId: "flights" }),
      };
      const performClientAction = vi.fn().mockResolvedValue(undefined);
      const onDecision = vi.fn();
      const results: unknown[] = [];
      // The app's click makes the model call a tool that needs approval.
      const click = async () => {
        const result = await bindEvalModelToolApprovals(tools, 0).book.execute!({ seat: "1A" }, { toolCallId: "call-1", messages: [] });
        results.push(result);
        return { ok: true, reason: JSON.stringify(result) };
      };
      // A rule for another tool, so no rule fits the call the app makes.
      const rules = [{ server: "Flights", tool: "cancel", action: "approve" as const }];
      const inScope = <T>(body: () => Promise<T>) => withModelToolApprovals(
        {
          rules, selectedServerIds: ["flights"], serverName: () => "Flights", requireToolApproval: true,
          browser: { performClientAction }, onDecision,
        },
        body,
      );
      return { execute, click, inScope, onDecision, results };
    }

    it("denies an approval no rule decides when canApprove is off, without asking the agent", async () => {
      const f = approvalFixture();
      const { model, requests } = scriptedModel(['{"action":"click","target":1}', '{"action":"finish","summary":""}']);
      const { args, browser } = run({ model });
      browser.clickPersonaAppControl.mockImplementation(f.click);

      await f.inScope(() => runAgentStep(args));

      expect(f.execute).not.toHaveBeenCalled();
      expect(requests.some(({ prompt }) => prompt.startsWith("Decide"))).toBe(false);
      expect(f.onDecision.mock.calls[0]![0].name).toBe("Saved client approval denied, no rule fits this call");
    });

    it("lets the agent decide an approval no rule decides when canApprove is on", async () => {
      const f = approvalFixture();
      const { model, requests } = scriptedModel([
        '{"action":"click","target":1}', '{"action":"approve"}', '{"action":"finish","summary":""}',
      ]);
      const { args, browser } = run({ model, step: step({ canApprove: true }) });
      browser.clickPersonaAppControl.mockImplementation(f.click);

      await f.inScope(() => runAgentStep(args));

      expect(f.execute).toHaveBeenCalledTimes(1);
      expect(requests[1]!.prompt).toContain('{"tool":"book","arguments":{"seat":"1A"}}');
      expect(f.onDecision.mock.calls[0]![0].name).toBe("Agent step approved the call");
    });

    it("reads the agent's denial as the case's own: the call never ran, and it is no tool error", async () => {
      const f = approvalFixture();
      const { model } = scriptedModel([
        '{"action":"click","target":1}', '{"action":"deny"}', '{"action":"finish","summary":""}',
      ]);
      const { args, browser } = run({ model, step: step({ canApprove: true }) });
      browser.clickPersonaAppControl.mockImplementation(f.click);

      await f.inScope(() => runAgentStep(args));

      expect(f.execute).not.toHaveBeenCalled();
      expect(f.onDecision.mock.calls[0]![0].name).toBe("Agent step denied the call");
      expect(f.results).toEqual([expect.objectContaining({ [CLIENT_DENIAL_MARKER]: "denied" })]);
      expect(f.results[0]).not.toHaveProperty("isError");
    });

    it("hands a question no saved reply fits to the agent", async () => {
      const resolver = createInputAnswerResolver({ answers: [] });
      const replies: unknown[] = [];
      const { model } = scriptedModel([
        decide("", '{"action":"click","target":1}'),
        decide('{"action":"accept","content":{"seat":"1A"}}'),
        '{"action":"finish","summary":""}',
      ]);
      const { args, browser } = run({ model });
      browser.clickPersonaAppControl.mockImplementation(async () => {
        replies.push(await resolver.elicitationCallback({
          requestId: "q-1",
          serverId: "flights",
          message: "Which seat?",
          schema: { type: "object", properties: { seat: { type: "string" } }, required: ["seat"] },
        }));
        return { ok: true };
      });

      await runAgentStep(args);

      expect(replies).toEqual([{ action: "accept", content: { seat: "1A" } }]);
      expect(resolver.exchanges[0]).toMatchObject({ action: "accept", note: "no reply was set, so the agent step decided" });
      // After the step, the same question is declined again.
      expect(await resolver.elicitationCallback({ requestId: "q-2", serverId: "flights", message: "Which seat?", schema: {} }))
        .toEqual({ action: "decline" });
    });
  });
});
