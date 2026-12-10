import { describe, expect, it } from "vitest";
import { projectRecordedAppTrace } from "../src/contract/recorded-app-trace.js";

describe("projectRecordedAppTrace", () => {
  it("projects a goal run exactly as before person steps existed", () => {
    const trace = projectRecordedAppTrace({
      widgetRenderObservations: [
        {
          toolCallId: "call-1",
          toolName: "show_form",
          serverId: "srv-1",
          status: "rendered",
        },
        {
          toolCallId: "call-2",
          toolName: "show_other",
          status: "mount_failed",
        },
      ],
      browserInteractionSteps: [
        {
          toolCallId: "call-1",
          stepIndex: 0,
          promptIndex: 0,
          elapsedMs: 4,
          ts: 100,
          action: "left_click",
          actor: "persona",
          ok: true,
          target: { role: "button", name: "Save" },
          followUps: ["A widget message"],
          text: "ignored",
          toolName: "show_form",
        },
        {
          toolCallId: "call-1",
          stepIndex: 1,
          promptIndex: 0,
          elapsedMs: 6,
          ts: 110,
          action: "type",
          actor: "persona",
          ok: false,
        },
      ],
      personaAppActions: { attempted: 2, succeeded: 1, elapsedMs: 10 },
    });
    // Captured from the projection before this change.
    expect(JSON.stringify(trace)).toBe(
      '{"apps":[{"toolCallId":"call-1","toolName":"show_form","serverId":"srv-1"}],"actions":[{"toolCallId":"call-1","stepIndex":0,"promptIndex":0,"elapsedMs":4,"ts":100,"action":"left_click","actor":"persona","ok":true,"target":{"role":"button","name":"Save"},"requiresModelFollowUp":true},{"toolCallId":"call-1","stepIndex":1,"promptIndex":0,"elapsedMs":6,"ts":110,"action":"type","actor":"persona","ok":false,"requiresModelFollowUp":false}],"summary":{"attempted":2,"succeeded":1,"elapsedMs":10},"truncated":false}'
    );
  });

  it("returns a Playground chat's person steps with their app, locator and typing", () => {
    const step = {
      toolCallId: "call-1",
      promptIndex: 1,
      ts: 200,
      toolName: "book_flight",
      actor: "person" as const,
    };
    const trace = projectRecordedAppTrace({
      browserInteractionSteps: [
        {
          ...step,
          stepIndex: 0,
          elapsedMs: 900,
          action: "left_click",
          locator: { role: { role: "button", name: "Book" } },
        },
        {
          ...step,
          stepIndex: 1,
          elapsedMs: 300,
          action: "type",
          locator: { testId: "card", nth: 1 },
          text: "{{secret:?}}",
        },
        // A locator the contract can't read is left out, not a failed read.
        {
          ...step,
          stepIndex: 2,
          elapsedMs: 10,
          action: "left_click",
          locator: {},
        },
      ],
    });
    expect(trace?.actions).toEqual([
      expect.objectContaining({
        actor: "person",
        action: "left_click",
        toolName: "book_flight",
        locator: { role: { role: "button", name: "Book" } },
      }),
      expect.objectContaining({
        actor: "person",
        action: "type",
        stepIndex: 1,
        locator: { testId: "card", nth: 1 },
        text: "{{secret:?}}",
      }),
      expect.not.objectContaining({ locator: expect.anything() }),
    ]);
    expect(trace?.summary).toEqual({
      attempted: 0,
      succeeded: 0,
      elapsedMs: 0,
    });
    expect(trace?.apps).toEqual([]);
  });

  it("has no recording when neither a persona nor a person acted", () => {
    expect(
      projectRecordedAppTrace({
        browserInteractionSteps: [
          {
            toolCallId: "c",
            stepIndex: 0,
            promptIndex: 0,
            elapsedMs: 1,
            ts: 1,
            action: "left_click",
            actor: "model",
          },
        ],
      })
    ).toBeUndefined();
  });
});
