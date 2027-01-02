import { expect, it } from "vitest";
import {
  initialEvalStreamState,
  mergeStreamingTrace,
  reduceEvalStreamEvent,
} from "../eval-stream-reducer";

// Which events a viewer sees, in any order, is held by the rule in
// eval-stream-reducer.property.test.ts. These are the exact shapes.

it("projects a live browser frame onto the persisted step-view shape", () => {
  const where = { promptIndex: 0, toolCallId: "tc-1", stepIndex: 0 };
  const frame = { sequence: 1, ...where, action: "left_click", ts: 5_000 };
  const project = (more: object) =>
    reduceEvalStreamEvent(initialEvalStreamState, {
      type: "browser_frame",
      frame: { ...frame, ...more },
    }).liveBrowserSteps;

  // The live channel carries the bytes, not a storage reference: the durable
  // upload hasn't happened yet at capture time. No video exists until the run
  // ends, so there is nothing to seek to.
  expect(
    project({ coordinateX: 12, coordinateY: 34, thumbnailBase64: "aGk=" }),
  ).toEqual([
    expect.objectContaining({
      ...where,
      action: "left_click",
      coordinateX: 12,
      coordinateY: 34,
      screenshotUrl: "data:image/jpeg;base64,aGk=",
    }),
  ]);
  // The left edge is a place, not a missing one.
  expect(
    project({
      coordinateX: 0,
      thumbnailBase64: "aGk=",
      thumbnailMediaType: "image/png",
    }),
  ).toEqual([
    expect.objectContaining({
      coordinateX: 0,
      screenshotUrl: "data:image/png;base64,aGk=",
    }),
  ]);
  const [bare] = project({});
  expect(bare).not.toHaveProperty("coordinateX");
  expect(bare).not.toHaveProperty("coordinateY");
  expect(bare?.screenshotUrl).toBeFalsy();
  expect(bare?.videoOffsetMs).toBeUndefined();
});

it("adds draft messages to a snapshot without touching its spans", () => {
  const user = { role: "user" as const, content: "Hello" };
  const draft = { role: "assistant" as const, content: "Draft answer" };
  const spans = [
    {
      id: "step-1",
      category: "step" as const,
      name: "Step 1",
      promptIndex: 0,
      stepIndex: 0,
      startMs: 0,
      endMs: 10,
      status: "ok" as const,
    },
  ];
  expect(
    mergeStreamingTrace({ traceVersion: 1, messages: [user], spans }, [draft]),
  ).toEqual({ traceVersion: 1, messages: [user, draft], spans });
});
