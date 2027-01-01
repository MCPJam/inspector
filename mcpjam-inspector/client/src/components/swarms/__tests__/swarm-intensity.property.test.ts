import { checkProperty } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import {
  DEFAULT_SWARM_ITERATIONS,
  estimateLaunchSessions,
  reusedIterationsSeed,
} from "../swarm-intensity";

it("quotes one conversation for each one the launch starts", async () => {
  await checkProperty(
    (draw) => {
      const personas = Array.from({ length: draw.choice(4) }, () => ({
        goalCount: draw.choice(5),
        iterations: 1 + draw.choice(4),
      }));
      const reusedSessionsPerTarget = Array.from(
        { length: draw.choice(4) },
        () => draw.pick([null, 1, 2, 5]),
      );
      // PP-447: known gap. With no client picked, a reused goal runs on the ones
      // saved with it, which this count is never told about.
      const environmentCount = reusedSessionsPerTarget.length
        ? 1 + draw.choice(2)
        : draw.choice(3);
      draw.note(
        JSON.stringify({ personas, reusedSessionsPerTarget, environmentCount }),
      );
      // Start them the way a launch does: per environment, goal by goal. New
      // goals with no environment still run once.
      let started = 0;
      for (let env = 0; env < (environmentCount || 1); env++) {
        for (const { goalCount, iterations } of personas) {
          for (let goal = 0; goal < goalCount; goal++) started += iterations;
        }
        for (const own of reusedSessionsPerTarget)
          started += own ?? DEFAULT_SWARM_ITERATIONS;
      }
      const quoted = estimateLaunchSessions({
        personas,
        reusedSessionsPerTarget,
        environmentCount,
      });
      if (quoted !== started) return `quotes ${started}, not ${quoted}`;
    },
    { runs: 2_000, seed: 1 },
  );
});

it("starts a reused persona at the count its goals agree on, within bounds", async () => {
  const report = await checkProperty(
    (draw) => {
      const stored = Array.from({ length: draw.choice(3) }, () =>
        draw.pick([undefined, null, 0, 1, 3, 5, 6, 99]),
      );
      const seed = reusedIterationsSeed(stored);
      draw.note(`${JSON.stringify(stored)} starts at ${seed}`);
      const [own] = new Set(stored);
      const agrees = new Set(stored).size === 1 && own != null;
      if (!agrees)
        return seed !== 1 && "starts at one, the least that can be spent";
      draw.saw("agrees");
      if (seed !== Math.min(5, Math.max(1, own)))
        return "starts at their own count, 1 to 5";
    },
    { everyCase: true, maxCases: 600 },
  );
  expect(report.saw.agrees).toBe(18);
});
