import { checkProperty } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import {
  TunnelAttempt,
  relayFailureCode,
  type TunnelEvent,
} from "../src/internal/tunnel-telemetry.js";

it("keeps only the first setup outcome and only records disconnects after readiness", async () => {
  const { saw } = await checkProperty(
    (draw) => {
      const events: TunnelEvent[] = [];
      const surface = draw.pick(["cli", "ui"] as const);
      const attempt = new TunnelAttempt(surface, (event) => events.push(event));
      const outcomes = ["ready", "failed", "cancelled", "reused"] as const;
      const first = draw.pick(outcomes);
      const late = draw.pick(outcomes);
      attempt.start();
      attempt.start();
      attempt.disconnected();
      for (const result of [first, late]) {
        if (result === "failed")
          attempt.fail("relay", relayFailureCode(new Error("private")));
        else attempt.finish(result);
      }
      attempt.disconnected();
      attempt.disconnected();
      draw.saw(first);
      expect(events.map((e) => e.outcome)).toEqual(
        first === "ready"
          ? ["started", "ready", "disconnected"]
          : ["started", first]
      );
      expect(new Set(events.map((e) => e.attempt_id)).size).toBe(1);
      expect(events.every((e) => e.tunnel_surface === surface)).toBe(true);
      expect(JSON.stringify(events)).not.toContain("private");
    },
    { everyCase: true, maxCases: 32 }
  );
  expect(saw).toEqual({ ready: 8, failed: 8, cancelled: 8, reused: 8 });
});

it("a broken analytics sink cannot fail the tunnel or send an orphan outcome", () => {
  let calls = 0;
  const attempt = new TunnelAttempt("ui", () => {
    calls++;
    throw new Error("unavailable");
  });
  attempt.start();
  attempt.finish("ready");
  attempt.disconnected();
  expect(calls).toBe(1);
});
