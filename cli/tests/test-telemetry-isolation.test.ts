import assert from "node:assert/strict";
import test from "node:test";
import { checkProperty } from "@mcpjam/testing/property";
import { cliTestEnvironment } from "../scripts/run-tests.mjs";

test("unit tests and their subprocesses opt out even on GitHub Actions", async () => {
  const report = await checkProperty(
    (draw) => {
      const ci = draw.pick([true, false]);
      const setting = draw.pick([undefined, "0", "1"]);
      const parent = {
        GITHUB_ACTIONS: ci ? "true" : undefined,
        MCPJAM_TELEMETRY_DISABLED: setting,
        NODE_OPTIONS: "--enable-source-maps",
      };
      const child = cliTestEnvironment(parent);
      draw.saw(ci ? "ci" : "local");
      assert.equal(child.MCPJAM_TELEMETRY_DISABLED, "1");
      assert.equal(child.GITHUB_ACTIONS, parent.GITHUB_ACTIONS);
      assert.match(child.NODE_OPTIONS ?? "", /^--enable-source-maps --import=.*no-managed-settings\.mjs$/);
      assert.equal(parent.MCPJAM_TELEMETRY_DISABLED, setting);
    },
    { everyCase: true, maxCases: 6, maxMs: 200 },
  );
  assert.deepEqual({ ...report.saw }, { ci: 3, local: 3 });
});
