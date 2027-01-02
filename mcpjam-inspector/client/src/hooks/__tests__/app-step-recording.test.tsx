import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({ recordedCases: true }));
const mutation = vi.hoisted(() => vi.fn(async (_ref: unknown, args: { browserInteractionSteps?: unknown[] }) => ({
  steps: args.browserInteractionSteps?.length ?? 0,
})));
vi.mock("@/lib/feature-flags", () => ({
  useFeatureFlagEnabled: (key: string) => key === "eval-recorded-cases" && flags.recordedCases,
}));
vi.mock("convex/react", () => ({ useConvex: () => ({ mutation }) }));

import { useAppStepRecording } from "../use-decision-recording";
import { createPlaygroundClientSession, usePlaygroundClientSession } from "../use-playground-client-session";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const user = (id: string, text: string) => ({ id, role: "user" as const, parts: [{ type: "text" as const, text }] });
const chat = (status: "ready" | "streaming") => ({
  sessionId: "chat", status, pendingElicitations: [],
  addToolApprovalResponse: vi.fn(), respondToElicitation: vi.fn(),
  messages: [user("u1", "Find flights"), user("u2", "Book the first")],
});
const click = { kind: "click", target: { role: { role: "button", name: "Book" } } };

function recordInChat() {
  const { result } = renderHook(() => ({
    session: usePlaygroundClientSession(), appSteps: useAppStepRecording(true),
  }));
  const { session, appSteps } = result.current;
  session.update({ ...chat("ready"), appStepRecorder: appSteps });
  return { session, appSteps };
}

describe("Playground app step recording", () => {
  beforeEach(() => {
    mutation.mockClear();
    flags.recordedCases = true;
  });

  it("stores an ordinary chat's clicks and typing on the session while the flag is on", async () => {
    const { session } = recordInChat();
    const recorder = session.appRecorder;
    expect(recorder.recordCapable).toBe(true);
    recorder.onRecorderReady?.({ toolCallId: "call-1", toolName: "book_flight", promptIndex: 0 });
    recorder.onRecorderStep?.({ toolCallId: "call-1", toolName: "book_flight", promptIndex: 0, step: click });
    recorder.onRecorderStep?.({
      toolCallId: "call-1", toolName: "book_flight", promptIndex: 0,
      step: { kind: "type", target: { testId: "card" }, text: "{{secret:?}}" },
    });
    await settle();
    const steps = mutation.mock.calls.flatMap(([, args]) => args.browserInteractionSteps ?? []);
    expect(mutation).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ chatSessionId: "chat", promptIndex: 1 }));
    expect(steps).toEqual([
      expect.objectContaining({
        actor: "person", toolCallId: "call-1", toolName: "book_flight", stepIndex: 0,
        action: "left_click", locator: click.target, elapsedMs: expect.any(Number), ts: expect.any(Number),
      }),
      expect.objectContaining({ stepIndex: 1, action: "type", text: "{{secret:?}}", locator: { testId: "card" } }),
    ]);
  });

  it("records nothing while the flag is off", async () => {
    flags.recordedCases = false;
    const { session, appSteps } = recordInChat();
    expect(appSteps).toBeUndefined();
    session.appRecorder.onRecorderStep?.({ toolCallId: "call-1", toolName: "book_flight", promptIndex: 0, step: click });
    await settle();
    expect(mutation).not.toHaveBeenCalled();
  });

  it("numbers and times each app's steps, waits for the turn to end, and ignores anything else the app posts", () => {
    let clock = 1_000;
    const adapter = createPlaygroundClientSession(() => clock);
    const add = vi.fn();
    const flush = vi.fn(async () => undefined);
    adapter.update({ ...chat("streaming"), appStepRecorder: { add, flush } });
    const recorder = adapter.appRecorder;
    recorder.onRecorderReady?.({ toolCallId: "a", toolName: "app_a", promptIndex: 0 });
    clock = 1_500;
    recorder.onRecorderReady?.({ toolCallId: "a", toolName: "app_a", promptIndex: 0 });
    recorder.onRecorderStep?.({ toolCallId: "a", toolName: "app_a", promptIndex: 0, step: click });
    clock = 1_800;
    recorder.onRecorderStep?.({ toolCallId: "b", toolName: "app_b", promptIndex: 0, step: { ...click, clickType: "right" } });
    recorder.onRecorderStep?.({ toolCallId: "a", toolName: "app_a", promptIndex: 0, step: { ...click, clickType: "double" } });
    recorder.onRecorderStep?.({ toolCallId: "a", toolName: "app_a", promptIndex: 0, step: { kind: "click", target: {} } });
    recorder.onRecorderStep?.({ toolCallId: "a", toolName: "app_a", promptIndex: 0, step: { kind: "wait", ms: 10 } });
    expect(add.mock.calls.map(([, promptIndex, step]) => [promptIndex, step.toolCallId, step.stepIndex, step.action, step.elapsedMs]))
      .toEqual([[1, "a", 0, "left_click", 500], [1, "b", 0, "right_click", 0], [1, "a", 1, "double_click", 300]]);
    expect(flush).not.toHaveBeenCalled();
    adapter.update({ ...chat("ready"), appStepRecorder: { add, flush } });
    expect(flush).toHaveBeenCalledOnce();
  });
});
