import { test } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import { deferred } from "@mcpjam/testing/unit";
import { createRunLiveness } from "../run-liveness";

test("a run is known live as of the latest read that said so, in any order", async () => {
  await checkProperty(
    async (draw) => {
      let clock = 0;
      type Read = ReturnType<typeof deferred<boolean>>;
      const reads: { sentAt: number; read: Read }[] = [];
      const stop = new Error("the run was cancelled");
      const heard: unknown[] = [];
      let stops = 0;
      const liveness = createRunLiveness(
        () => {
          const read = deferred<boolean>();
          reads.push({ sentAt: clock, read });
          return read.promise;
        },
        () => clock,
      );
      let latest = Number.NEGATIVE_INFINITY;
      for (const step of Array.from({ length: draw.choice(10) }, () =>
        draw.pick(["send", "send", "live", "unknown", "stopped"]),
      )) {
        clock += 1;
        if (step === "send") {
          const open = reads.length;
          liveness.check().catch((error: unknown) => heard.push(error));
          if (reads.length !== open + 1) return "did not read the run";
        } else if (reads.length > 0) {
          const [{ sentAt, read }] = reads.splice(
            draw.choice(reads.length - 1),
            1,
          ) as [(typeof reads)[number]];
          if (step === "stopped") read.reject(stop);
          else read.resolve(step === "live");
          if (step === "stopped") stops += 1;
          if (step === "live") latest = Math.max(latest, sentAt);
          await new Promise(setImmediate);
          if (heard.length !== stops || heard.some((error) => error !== stop))
            return "did not pass on the stop";
        }
        if (liveness.confirmedAt() !== latest)
          return `said ${liveness.confirmedAt()}`;
      }
    },
    { runs: 500, seed: 64 },
  );
});
