import assert from "node:assert/strict";
import test from "node:test";
import { SUITE_FILE_CASE_ENGINE_CONTRACT_VERSION as version } from "@mcpjam/sdk";
import { checkProperty } from "@mcpjam/testing/property";
import { loadAppEvalEngine } from "../src/lib/app-eval-engine.js";
import { CliError } from "../src/lib/output.js";

test("only a callable engine with the exact contract can grade a suite", async () => {
  const report = await checkProperty(
    async (draw) => {
      const contract = draw.pick([
        version - 1,
        version,
        version + 1,
        undefined,
      ]);
      const state = draw.pick(["ready", "missing", "rejected"] as const);
      const run = async () => {
        throw new Error("Loading the engine executed a case");
      };
      let imports = 0;
      const result = loadAppEvalEngine(async () => {
        imports++;
        if (state === "rejected") throw new Error("Missing chunk");
        return {
          EVAL_ENGINE_CONTRACT_VERSION: contract,
          ...(state === "ready" ? { runSuiteFileCase: run } : {}),
        };
      });
      if (state === "ready" && contract === version) {
        draw.saw("accepted");
        assert.equal(await result, run);
      } else {
        const code =
          state === "ready"
            ? "EVAL_ENGINE_MISMATCH"
            : "EVAL_ENGINE_UNAVAILABLE";
        draw.saw(code);
        await assert.rejects(result, (err) => {
          assert.ok(err instanceof CliError);
          assert.equal(err.code, code);
          assert.equal(err.exitCode, 4);
          return true;
        });
      }
      assert.equal(imports, 1);
    },
    { everyCase: true, maxCases: 12, maxMs: 250 }
  );
  assert.deepEqual(
    { ...report.saw },
    {
      accepted: 1,
      EVAL_ENGINE_MISMATCH: 3,
      EVAL_ENGINE_UNAVAILABLE: 8,
    }
  );
});
