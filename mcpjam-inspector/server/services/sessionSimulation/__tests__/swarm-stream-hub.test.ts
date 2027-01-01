import { checkProperty } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import type { SwarmStreamEvent } from "../../../../shared/swarm-stream-events.js";
import { JourneyRunStreamHub } from "../swarm-stream-hub.js";

const KEPT_EVENTS = 200;
const KEPT_FRAMES = 64;

// Pictures come first: the stream route closes on a replayed `run_complete`, so
// a viewer who joins after the run would never get one that came after it.
it("gives a late viewer each session's newest picture, then the latest events, once", async () => {
  const report = await checkProperty(
    (draw) => {
      const hub = new JourneyRunStreamHub();
      let id = 0;
      const events: SwarmStreamEvent[] = [];
      /** Newest frame per session, least recently updated first. */
      const frames = new Map<string, SwarmStreamEvent>();
      const viewers: {
        got: SwarmStreamEvent[];
        want: SwarmStreamEvent[];
        leave: () => void;
      }[] = [];
      hub.subscribe(() => {
        throw new Error("a viewer that fails");
      });

      const emit = (type: string, chatSessionId: string) => {
        const event = {
          type,
          chatSessionId,
          id: id++,
        } as unknown as SwarmStreamEvent;
        if (type !== "browser_frame") events.push(event);
        else if (chatSessionId) {
          frames.delete(chatSessionId);
          frames.set(chatSessionId, event);
          if (frames.size > KEPT_FRAMES)
            frames.delete(frames.keys().next().value!);
        }
        for (const viewer of viewers) viewer.want.push(event);
        hub.emit(event);
      };

      const steps = Array.from({ length: draw.choice(8) }, () => {
        const step = draw.pick(["events", "frames", "join", "leave"]);
        const many = draw.pick([1, 3, KEPT_FRAMES + 2, KEPT_EVENTS + 5]);
        if (step === "events") {
          for (let at = 0; at < many; at++) emit("text_delta", "s-0");
        }
        if (step === "frames") {
          const from = draw.choice(3);
          for (let at = 0; at < Math.min(many, 80); at++)
            emit("browser_frame", `s-${from + at}`);
          emit("browser_frame", "");
        }
        if (step === "join") {
          const want = [...frames.values(), ...events.slice(-KEPT_EVENTS)];
          const got: SwarmStreamEvent[] = [];
          viewers.push({
            got,
            want,
            leave: hub.subscribe((event) => void got.push(event)),
          });
          if (events.length > KEPT_EVENTS)
            draw.saw("joined after events were dropped");
          if (frames.size === KEPT_FRAMES)
            draw.saw("joined with every frame slot full");
        }
        if (step === "leave") viewers.shift()?.leave();
        return `${step} ${many}`;
      });
      draw.note(steps.join(", "));
      for (const { got, want } of viewers) {
        draw.note(`a viewer got ${got.length} of ${want.length}`);
        if (got.length !== want.length)
          return "misses nothing, repeats nothing";
        if (got.some((event, at) => event !== want[at]))
          return "keeps the order";
      }
      if (hub.listenerCount !== viewers.length + 1) return "forgets who left";
    },
    { runs: 1_500, seed: 1 },
  );
  for (const count of Object.values(report.saw))
    expect(count).toBeGreaterThan(50);
  expect(Object.keys(report.saw)).toHaveLength(2);
});
