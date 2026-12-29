import assert from "node:assert/strict";
import test from "node:test";
import { checkProperty } from "@mcpjam/testing/property";
import {
  gateCodes,
  runCodes,
  runIds,
  runVerdict,
} from "./mcp-dogfood-fixture.mjs";

test("only a measured run with an explicit gate pass can promote", async () => {
  const { cases, saw } = await checkProperty(
    (draw) => {
      const id = draw.pick(runIds);
      const run = draw.pick(runCodes);
      const gate = draw.pick(gateCodes);
      const { verdict, status } = runVerdict(id, run, gate);
      const measured = id !== "" && (run === "0" || run === "1");
      const approved = measured && gate === "0";

      // A measured failure can have an explicit waiver. Rejecting every
      // failure would lose that case, while trusting exit zero skips the gate.
      draw.saw(approved ? "approved" : "blocked");
      if (approved) {
        draw.saw(run === "1" ? "waiver" : "passed");
        assert.equal(verdict, "pass");
        assert.equal(status, 0);
      } else {
        assert.notEqual(verdict, "pass");
        assert.equal(status, 1);
        if (!run) assert.equal(verdict, "not-run");
        else if (measured && gate === "1") assert.equal(verdict, "fail");
        else assert.equal(verdict, "no-verdict");
      }
      draw.saw(verdict);
    },
    { everyCase: true, maxCases: 96 },
  );
  assert.equal(cases, 96);
  assert.deepEqual(
    { ...saw },
    {
      approved: 2,
      blocked: 94,
      passed: 1,
      waiver: 1,
      pass: 2,
      fail: 2,
      "not-run": 12,
      "no-verdict": 80,
    },
  );
});
