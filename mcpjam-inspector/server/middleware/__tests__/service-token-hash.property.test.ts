import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import { tokenHashMatches } from "../service-token-hash.js";

const ENV = "MCPJAM_TEST_SERVICE_TOKEN_HASH";
const TOKENS = ["slk_a", "slk_b", "slk_é", ""];
const hashOf = (token: string) =>
  createHash("sha256").update(token).digest("hex");

afterEach(() => vi.unstubAllEnvs());

it("matches only the token whose hash was configured", async () => {
  const report = await checkProperty(
    (draw) => {
      const given = draw.pick(TOKENS);
      const own = draw.pick(TOKENS);
      const [configured, usable] = draw.pick([
        [hashOf(own), true],
        // Pasted by hand, so case and stray spaces do not count.
        [` ${hashOf(own).toUpperCase()}\n`, true],
        [hashOf(own).slice(1), false],
        [`${hashOf(own)}0`, false],
        [own, false],
        ["", false],
        [undefined, false],
      ] as const);
      vi.stubEnv(ENV, configured);
      const expected = usable && given === own;
      draw.note(`${given} against ${configured}`);
      if (expected) draw.saw("match");
      if (tokenHashMatches(given, ENV) !== expected) {
        return "a token matches exactly its own configured hash";
      }
    },
    { everyCase: true, maxCases: 200 },
  );
  expect(report.saw.match).toBe(TOKENS.length * 2);
});
