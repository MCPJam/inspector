import assert from "node:assert/strict";
import test from "node:test";
import { checkProperty } from "@mcpjam/testing/property";
import {
  gateCodes,
  run,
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

test("access failures stop after one launch and identify both key settings", async () => {
  const { cases, saw } = await checkProperty(
    (draw) => {
      const event = draw.pick(["schedule", "workflow_dispatch"]);
      const key = draw.pick(["synthetic-default", "synthetic-dedicated"]);
      const auth = draw.pick([true, false]);
      const { logs, outputs, summary } = run({
        event,
        key,
        code: auth ? 3 : 2,
        error: auth
          ? { code: "UNAUTHORIZED", message: key }
          : {
              code: "NOT_FOUND",
              message: `Project "chosen" was not found. Available projects: ${key}`,
            },
      });
      assert.match(
        outputs,
        event === "schedule"
          ? /mcpjam-mcp-production\.yaml --project chosen/
          : /mcpjam-mcp\.yaml --project chosen/,
      );
      assert.match(summary, auth ? /authentication failed/ : /project access/);
      assert.match(summary, /MCPJAM_DOGFOOD_API_KEY.*MCPJAM_API_KEY/);
      assert.doesNotMatch(logs + outputs + summary, /synthetic-/);
      assert.match(outputs, /^run_id=$/m);
      draw.saw(auth ? "authentication" : "project");
      draw.saw(event);
    },
    { everyCase: true, maxCases: 8 },
  );
  assert.equal(cases, 8);
  assert.deepEqual(
    { ...saw },
    { authentication: 4, project: 4, schedule: 4, workflow_dispatch: 4 },
  );
});
