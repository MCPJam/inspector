import { isDeepStrictEqual } from "node:util";
import { expect, test } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import type { EvalStreamEvent } from "@/shared/eval-stream-events";
import {
  initialEvalStreamState,
  mergeStreamingTrace,
  reduceEvalStreamEvent,
} from "../eval-stream-reducer";

/** One thing the server can say. A real run sends fewer orders than these. */
function drawEvent(draw: Draw): EvalStreamEvent {
  const turnIndex = draw.choice(2);
  switch (
    draw.pick([
      "text",
      "text",
      "start",
      "call",
      "result",
      "snapshot",
      "end",
      "frame",
      "status",
    ])
  ) {
    case "text":
      return { type: "text_delta", content: draw.pick(["a", "b ", ""]) };
    case "start":
      return {
        type: "turn_start",
        turnIndex,
        prompt: draw.pick(["Hi", "Go on"]),
      };
    case "call":
      return {
        type: "tool_call",
        toolName: "find",
        toolCallId: "c1",
        args: { q: 1 },
      };
    case "result":
      return {
        type: "tool_result",
        toolCallId: "c1",
        isError: draw.pick([undefined, true]),
        result: draw.pick([
          { ok: true },
          null,
          "text",
          { type: "error-text", value: "boom" },
          { type: "error-text", value: 5 },
          { type: "text", value: "boom" },
        ]),
      };
    case "snapshot":
      return {
        type: "trace_snapshot",
        turnIndex,
        snapshotKind: "step_finish",
        trace: {
          traceVersion: 1,
          messages: draw.pick([[], [{ role: "user", content: "Saved" }]]),
        },
        actualToolCalls: Array.from({ length: draw.choice(2) }, () => ({
          toolName: "find",
          arguments: {},
        })),
        usage: {
          inputTokens: 1,
          outputTokens: 2,
          totalTokens: draw.pick([3, 40]),
        },
      };
    case "end":
      return draw.pick<EvalStreamEvent>([
        { type: "turn_finish", turnIndex },
        { type: "step_finish", stepNumber: 1 },
        { type: "error", message: "lost" },
      ]);
    case "frame":
      return {
        type: "browser_frame",
        frame: {
          sequence: draw.choice(6),
          promptIndex: 0,
          toolCallId: draw.pick(["c1", "c2"]),
          stepIndex: draw.choice(1),
          action: "type",
          ts: draw.choice(9),
        },
      };
    default:
      return {
        type: "step_status",
        turnIndex,
        stepId: draw.pick([undefined, "s1"]),
        kind: draw.pick(["prompt", "assert"]),
        status: draw.pick(["running", "ok", "fail"]),
        detail: draw.pick([undefined, "why"]),
      };
  }
}

/** Fails on any later write, so an earlier view can't change on screen. */
function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freeze);
  }
  return value;
}

/** What a viewer should be shown, read from the whole history at once. */
function shown(events: EvalStreamEvent[]) {
  const last = events.map((event) => event.type).lastIndexOf("trace_snapshot");
  const snapshot = events[last];
  const messages: { role: string; content: unknown }[] = [];
  let calls = 0;
  for (const event of events.slice(last + 1)) {
    const previous = messages.at(-1);
    if (event.type === "turn_start") {
      messages.push({ role: "user", content: event.prompt });
    } else if (event.type === "text_delta") {
      if (
        previous?.role === "assistant" &&
        typeof previous.content === "string"
      ) {
        previous.content += event.content;
      } else messages.push({ role: "assistant", content: event.content });
    } else if (event.type === "tool_call") {
      const { toolName, toolCallId, args } = event;
      const content = [{ type: "tool-call", toolName, toolCallId, args }];
      messages.push({ role: "assistant", content });
      calls += 1;
    } else if (event.type === "tool_result") {
      const { toolCallId, result, isError } = event;
      const error =
        isError &&
        isDeepStrictEqual(result, { type: "error-text", value: "boom" });
      const part = { type: "tool-result", toolCallId, result, isError };
      const content = [error ? { ...part, error: "boom" } : part];
      messages.push({ role: "tool", content });
    }
  }
  const saved = snapshot?.type === "trace_snapshot" ? snapshot : undefined;
  return {
    messages: [...(saved?.trace.messages ?? []), ...messages],
    calls: calls + (saved?.actualToolCalls.length ?? 0),
    savedCalls: saved?.actualToolCalls ?? [],
    tokens: saved?.usage.totalTokens ?? 0,
  };
}

test("a viewer sees the last snapshot plus everything streamed since", async () => {
  const report = await checkProperty(
    (draw) => {
      const events = Array.from({ length: draw.choice(12) }, () =>
        drawEvent(draw),
      );
      draw.note(JSON.stringify(events));
      const state = freeze(events).reduce(
        (before, event) => freeze(reduceEvalStreamEvent(before, event)),
        freeze(initialEvalStreamState),
      );
      const envelope = mergeStreamingTrace(
        state.trace,
        state.draftMessages,
        state.liveBrowserSteps,
      );
      const expected = shown(events);

      // A frame counts only if it is newer than every one before it, and one
      // click has one place in the film however often it is photographed.
      let newest = 0;
      const film = new Map<string, number>();
      for (const event of events) {
        if (event.type !== "browser_frame" || event.frame.sequence <= newest)
          continue;
        newest = event.frame.sequence;
        film.set(
          `${event.frame.toolCallId}:${event.frame.stepIndex}`,
          event.frame.ts,
        );
      }
      const steps = envelope?.browserInteractionSteps ?? [];
      const got = steps.map((step) => [
        `${step.toolCallId}:${step.stepIndex}`,
        step.ts,
      ]);
      if (!isDeepStrictEqual(got, [...film])) return "wrong frames";

      if (state.toolCallCount !== expected.calls)
        return "wrong tool call count";
      if (!isDeepStrictEqual(state.actualToolCalls, expected.savedCalls))
        return "wrong saved calls";
      if (state.tokensUsed !== expected.tokens) return "wrong tokens";

      const turn = events
        .filter((event) =>
          ["turn_start", "turn_finish", "trace_snapshot"].includes(event.type),
        )
        .at(-1);
      const at = turn && "turnIndex" in turn ? turn.turnIndex : 0;
      if (state.currentTurnIndex !== at) return "wrong turn";
      const statuses = new Map<string, unknown>();
      for (const event of events) {
        if (event.type !== "step_status") continue;
        const key = event.stepId ?? `turn-${event.turnIndex}-${event.kind}`;
        statuses.set(key, [event.status, event.detail]);
      }
      const told = Object.entries(state.stepStatus).map(([key, entry]) => [
        key,
        [entry.status, entry.detail],
      ]);
      if (!isDeepStrictEqual(new Map(told as [string, unknown][]), statuses))
        return "wrong statuses";

      const recorded = events.some((event) => event.type === "trace_snapshot");
      if (!recorded && expected.messages.length === 0 && film.size === 0) {
        return envelope === null ? undefined : "an envelope around nothing";
      }
      if (envelope?.traceVersion !== 1) return "no envelope";
      if (!isDeepStrictEqual(envelope.messages, expected.messages))
        return "wrong messages";

      if (recorded && expected.messages.length > 1)
        draw.saw("snapshot and draft");
      if (film.size > 1) draw.saw("film");
    },
    { runs: 4000, seed: 81 },
  );
  expect(report.saw["snapshot and draft"]).toBeGreaterThan(300);
  expect(report.saw.film).toBeGreaterThan(100);
});
