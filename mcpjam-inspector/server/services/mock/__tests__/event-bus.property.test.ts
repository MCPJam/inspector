import { checkProperty } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import {
  acquireSharedBus,
  createEventBus,
  openSharedBuses,
  withFeed,
  type MockChangeEvent,
} from "../event-bus.js";

const raised = { kind: "tools_list_changed" } as const;

it("tells every open stream of a caller about a change once, and no other caller", async () => {
  const report = await checkProperty(
    (draw) => {
      type Stream = {
        key: string;
        heard: MockChangeEvent[];
        stop: () => void;
        bad: boolean;
      };
      type Request = {
        key: string;
        held: ReturnType<typeof acquireSharedBus>;
        streams: Stream[];
        ended: boolean;
      };
      const requests: Request[] = [];
      const errors: unknown[] = [];
      const listening = () => requests.flatMap((request) => request.streams);
      const steps = 3 + draw.choice(8);
      for (let step = 0; step < steps; step++) {
        const doing = draw.pick([
          "open",
          "listen",
          "raise",
          "raise",
          "end",
          "real change",
        ]);
        const request = requests[draw.choice(Math.max(0, requests.length - 1))];
        if (doing === "open") {
          const key = draw.pick(["ann", "bo"]);
          const held = acquireSharedBus(key, (error) => errors.push(error));
          requests.push({ key, held, streams: [], ended: false });
        } else if (doing === "listen" && request && !request.ended) {
          const bad = draw.choice(3) === 3;
          const heard: MockChangeEvent[] = [];
          const stop = request.held.bus.subscribe((event) => {
            heard.push(event);
            if (bad) throw new Error("listener failed");
          });
          request.streams.push({ key: request.key, heard, stop, bad });
        } else if (doing === "raise" && request) {
          const before = listening().map(({ heard }) => heard.length);
          const failed = errors.length;
          request.held.bus.publish(raised);
          draw.saw(request.ended ? "raised after its request ended" : "raised");
          for (const [i, stream] of listening().entries()) {
            const news = stream.heard.length - before[i]!;
            if (news !== (stream.key === request.key ? 1 : 0)) {
              return "reaches the caller's streams once, and nobody else's";
            }
          }
          const bad = listening().filter((s) => s.bad && s.key === request.key);
          if (errors.length - failed !== bad.length)
            return "reports a failed listener";
        } else if (doing === "end" && request) {
          for (const stream of request.streams) stream.stop();
          request.streams = [];
          request.held.release();
          request.ended = true;
        } else if (doing === "real change" && request && !request.ended) {
          const feed = createEventBus(() => {});
          const heard: MockChangeEvent[] = [];
          const own = withFeed(request.held.bus, feed);
          const stop = own.subscribe((event) => heard.push(event));
          const before = listening()
            .map((stream) => stream.heard.length)
            .join();
          feed.publish(raised);
          if (heard.length !== 1) return "its own stream hears the real server";
          if (
            listening()
              .map((s) => s.heard.length)
              .join() !== before
          ) {
            return "no other stream hears the real server";
          }
          own.publish(raised);
          if (heard.length !== 2) return "hears its own change once";
          stop();
          feed.publish(raised);
          request.held.bus.publish(raised);
          if (heard.length !== 2) return "hears nothing once stopped";
        }
        const open = new Set(
          requests.filter((r) => !r.ended).map((r) => r.key),
        );
        draw.note(`${doing} ${request?.key ?? ""}: ${openSharedBuses()} open`);
        if (openSharedBuses() !== open.size)
          return "keeps a bus only while a request is open";
      }
      for (const { held } of requests) held.release();
      if (openSharedBuses() !== 0) return "drops every bus at the end";
    },
    { runs: 5_000, seed: 1 },
  );
  expect(report.saw.raised).toBeGreaterThan(1_000);
  expect(report.saw["raised after its request ended"]).toBeGreaterThan(300);
});
