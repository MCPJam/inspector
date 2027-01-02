import { checkProperty } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import { MAX_REPLAY_LIMIT } from "@mcpjam/sdk/browser";
import { parseOptionalReplayLimit } from "../events-conformance-draft";

it("takes a whole number from 1 to the limit, and nothing else but an empty field", async () => {
  const report = await checkProperty(
    (draw) => {
      const around = draw.pick(["", " ", "\t"]);
      const kind = draw.pick(["empty", "allowed", "refused"] as const);
      const limit = 1 + draw.choice(MAX_REPLAY_LIMIT - 1);
      const typed = {
        empty: () => "",
        // Also written as 1e3 or 0x10: the number counts, not how it is typed.
        allowed: () =>
          draw.pick([
            String(limit),
            limit.toExponential(),
            `0x${limit.toString(16)}`,
          ]),
        refused: () =>
          draw.pick([
            "0",
            String(-1 - draw.choice(MAX_REPLAY_LIMIT)),
            String(MAX_REPLAY_LIMIT + 1 + draw.choice(MAX_REPLAY_LIMIT)),
            `${1 + draw.choice(MAX_REPLAY_LIMIT - 2)}.5`,
            "ten",
            "1 2",
            "Infinity",
          ]),
      }[kind]();
      draw.saw(kind);
      const parsed = parseOptionalReplayLimit(`${around}${typed}${around}`);
      if (kind === "refused") {
        if (parsed.ok) return `"${typed}" was taken`;
        return parsed.error.includes(`from 1 to ${MAX_REPLAY_LIMIT}`)
          ? undefined
          : "the error does not say what is allowed";
      }
      if (!parsed.ok) return `"${typed}" was refused`;
      const wanted = kind === "empty" ? undefined : limit;
      if (parsed.value !== wanted) return `"${typed}" became ${parsed.value}`;
    },
    { runs: 500, seed: 1, maxMs: 1_000 },
  );
  expect(report.saw.empty).toBeGreaterThan(50);
  expect(report.saw.allowed).toBeGreaterThan(50);
  expect(report.saw.refused).toBeGreaterThan(50);
});
