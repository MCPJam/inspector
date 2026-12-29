import assert from "node:assert/strict";
import test from "node:test";
import { Command } from "commander";
import { checkProperty } from "@mcpjam/testing/property";
import { normalizeCliError, operationalError } from "../src/lib/output.js";
import {
  captureCommandEvent,
  captureMcpToolEvent,
  initTelemetry,
} from "../src/lib/telemetry.js";
import {
  cleanTelemetryEnv,
  createRecordingClient,
  createStatePath,
} from "./support/telemetry-harness.js";

async function record(action: () => void) {
  const recorder = createRecordingClient();
  const program = new Command().name("mcpjam").exitOverride();
  initTelemetry(program, "0.0.0-test", {
    statePath: await createStatePath(),
    env: cleanTelemetryEnv(),
    createId: () => "11111111-1111-4111-8111-111111111111",
    createClient: recorder.createClient,
  });
  program.command("mcp").action(action);
  await program.parseAsync(["node", "mcpjam", "mcp"]);
  return recorder.events;
}

test("a command's operational failure stays distinct from an unexpected tool throw", async () => {
  const events = await record(() => {
    const tool = normalizeCliError(new Error("PRIVATE details"));
    captureMcpToolEvent({
      tool: "list_tools",
      success: false,
      durationMs: 14,
      errorCode: tool.code,
    });
    const failure = operationalError("PRIVATE path");
    captureCommandEvent(failure.exitCode, "error", failure.code);
  });
  assert.deepEqual(
    events.map(({ event, properties }) => [event, properties.error_code]),
    [
      ["cli_mcp_tool_called", "INTERNAL_ERROR"],
      ["cli_command", "OPERATIONAL_ERROR"],
    ],
  );
  assert.ok(!JSON.stringify(events).includes("PRIVATE"));
});

test("tool failures keep approved codes, never a code with private text attached", async () => {
  const events = await record(() => {});
  const report = await checkProperty(
    (draw) => {
      const code = draw.pick([
        "OPERATIONAL_ERROR",
        "INTERNAL_ERROR",
        "FORBIDDEN",
        "NOT_FOUND",
        "CONFLICT",
        "RATE_LIMITED",
        "FEATURE_NOT_SUPPORTED",
        "VALIDATION_ERROR",
        "GENERATION_FAILED",
        "UNSUPPORTED",
      ]);
      const known = draw.pick([true, false]);
      draw.saw(known ? "known" : "unknown");
      const before = events.length;
      captureMcpToolEvent({
        tool: "call_tool",
        success: false,
        durationMs: 10,
        errorCode: known ? code : code + "_PRIVATE",
      });
      assert.equal(events.length, before + 1);
      const event = events[before];
      assert.equal(event.properties.error_code, known ? code : "UNKNOWN_ERROR");
      assert.ok(!JSON.stringify(event).includes("PRIVATE"));
    },
    { everyCase: true, maxCases: 24, maxMs: 200 },
  );
  assert.deepEqual({ ...report.saw }, { known: 10, unknown: 10 });
});

test("suite refusal codes survive only as exact matches on cloud eval run", async () => {
  const report = await checkProperty(
    async (draw) => {
      const code = draw.pick([
        "CASE_SYNC_FAILED",
        "NO_ENABLED_CASES",
        "TOOL_POLICY_UNSUPPORTED",
        "REPETITIONS_CAP",
        "SUITE_FILE_INVALID",
        "IMPORT_REFERENCE_UNRESOLVED",
        "IMPORT_APPROVAL_INVALID",
        "IMPORT_APPROVAL_UNMAPPED",
        "CASE_DISABLED",
        "CASE_NOT_IN_FILE",
        "ENVIRONMENT_SERVERS_NOT_OVERRIDABLE",
      ]);
      const isRun = draw.pick([true, false]);
      const exact = draw.pick([true, false]);
      const recorder = createRecordingClient();
      const program = new Command().name("mcpjam").exitOverride();
      initTelemetry(program, "0.0.0-test", {
        statePath: await createStatePath(),
        env: cleanTelemetryEnv({ CI: "true" }),
        createId: () => "11111111-1111-4111-8111-111111111111",
        createClient: recorder.createClient,
      });
      const name = isRun ? "run" : "validate";
      program.command("cloud").command("eval").command(name).action(() => {
        captureCommandEvent(2, "error", exact ? code : code + "_PRIVATE");
      });
      await program.parseAsync(["node", "mcpjam", "cloud", "eval", name]);
      assert.equal(recorder.events.length, 1);
      const [event] = recorder.events;
      const preserve = exact && isRun;
      draw.saw(preserve ? "preserved" : "redacted");
      // Other commands and nonmatches still use the historical server bucket.
      const fallback = code === "ENVIRONMENT_SERVERS_NOT_OVERRIDABLE"
        ? "SERVER_ERROR"
        : "UNKNOWN_ERROR";
      assert.equal(event.properties.error_code, preserve ? code : fallback);
      assert.ok(!JSON.stringify(event).includes("PRIVATE"));
    },
    { everyCase: true, maxCases: 48, maxMs: 5000 },
  );
  assert.deepEqual({ ...report.saw }, { preserved: 11, redacted: 33 });
});
