import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  readlinkSync,
} from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { uploadLocalEvalRun } from "@mcpjam/sdk";
import { checkProperty } from "@mcpjam/testing/property";
import { Command } from "commander";
import {
  canSendTelemetry,
  captureCommandEvent,
  captureUsageErrorEvent,
  getTelemetryStatus,
  initTelemetry,
  setTelemetryEnabled,
} from "../src/lib/telemetry.js";
import {
  cleanTelemetryEnv,
  createRecordingClient,
  createStatePath,
} from "./support/telemetry-harness.js";

async function exercise(
  statePath: string,
  env: NodeJS.ProcessEnv,
  debug: boolean,
) {
  const recorder = createRecordingClient();
  let created = 0;
  let stderr = "";
  const program = new Command().name("mcpjam");
  const options = {
    statePath,
    env: cleanTelemetryEnv({
      ...env,
      MCPJAM_TELEMETRY_DEBUG: debug ? "1" : "0",
    }),
    createClient() {
      created++;
      return recorder.createClient();
    },
    stderr: {
      write: (chunk: string) => {
        stderr += chunk;
      },
    },
  };
  const status = getTelemetryStatus(options);
  initTelemetry(program, "0.0.0-test", options);
  program.command("mcp").action(() => captureCommandEvent(0, "ok"));
  await program.parseAsync(["node", "mcpjam", "mcp"]);
  const relay = canSendTelemetry();
  initTelemetry(program, "0.0.0-test", options);
  captureUsageErrorEvent(["private-input"]);
  return { status, relay, created, events: recorder.events, stderr };
}

test("both opt-out variables protect commands, parse errors and the tunnel declaration", async () => {
  const report = await checkProperty(
    async (draw) => {
      const key = draw.pick(["DO_NOT_TRACK", "MCPJAM_TELEMETRY_DISABLED"]);
      const value = draw.pick(["true", "1", "false", "0", undefined]);
      const debug = draw.pick([false, true]);
      const enabled = value !== "true" && value !== "1";
      const statePath = await createStatePath();
      const result = await exercise(statePath, { [key]: value }, debug);
      draw.saw(enabled ? "enabled" : key);
      assert.equal(result.status.disableReason, enabled ? null : key);
      assert.equal(result.status.enabled, enabled);
      assert.equal(result.relay, enabled && !debug);
      assert.equal(result.created, enabled && !debug ? 2 : 0);
      assert.equal(result.events.length, enabled && !debug ? 2 : 0);
      assert.equal(result.stderr.includes("telemetry debug"), enabled && debug);
      assert.equal(existsSync(statePath), enabled);
    },
    { everyCase: true, maxCases: 20 },
  );
  assert.deepEqual(
    { ...report.saw },
    { enabled: 12, DO_NOT_TRACK: 4, MCPJAM_TELEMETRY_DISABLED: 4 },
  );
});

test("unreadable or damaged preferences stay untouched until repaired or explicitly replaced", async () => {
  const report = await checkProperty(
    async (draw) => {
      const contents = draw.pick([
        '{"enabled":false',
        '{"enabled":false}',
        '{"version":1,"enabled":false,"installId":"bad","createdAt":"x","updatedAt":"x"}',
        null,
      ]);
      const debug = draw.pick([false, true]);
      const statePath = await createStatePath();
      // A directory makes readFile fail even when the runner owns the files.
      if (contents === null) mkdirSync(statePath);
      else writeFileSync(statePath, contents);
      const result = await exercise(statePath, {}, debug);
      assert.equal(result.status.enabled, false);
      assert.equal(result.status.disableReason, "unreadable-state");
      assert.equal(result.relay, false);
      assert.equal(result.created, 0);
      assert.equal(result.stderr, "");
      draw.saw(contents === null ? "unreadable" : "damaged");
      if (contents !== null) {
        assert.equal(readFileSync(statePath, "utf8"), contents);
        setTelemetryEnabled(true, { statePath });
        const recovered = await exercise(statePath, {}, false);
        assert.equal(recovered.events.length, 2);
        assert.equal(recovered.relay, true);
      }
    },
    { everyCase: true, maxCases: 8 },
  );
  assert.deepEqual({ ...report.saw }, { unreadable: 2, damaged: 6 });
});

test(
  "a broken preferences symlink cannot be replaced by first-run defaults",
  { skip: process.platform === "win32" },
  async () => {
    const statePath = await createStatePath();
    symlinkSync("unavailable", statePath);
    const result = await exercise(statePath, {}, false);
    assert.equal(result.created, 0);
    assert.equal(result.relay, false);
    assert.equal(readlinkSync(statePath), "unavailable");
  },
);

test("automatic ID creation cannot overwrite a concurrent preference", async () => {
  const report = await checkProperty(
    async (draw) => {
      const choice = draw.pick(["enable", "disable", "corrupt"]);
      const statePath = await createStatePath();
      const recorder = createRecordingClient();
      const program = new Command().name("mcpjam");
      const winner = "11111111-1111-4111-8111-111111111111";
      let original = "";
      initTelemetry(program, "0.0.0-test", {
        statePath,
        env: cleanTelemetryEnv(),
        createClient: recorder.createClient,
        createId() {
          if (choice === "corrupt") writeFileSync(statePath, "{");
          else
            setTelemetryEnabled(choice === "enable", {
              statePath,
              createId: () => winner,
            });
          original = readFileSync(statePath, "utf8");
          return "22222222-2222-4222-8222-222222222222";
        },
      });
      program.command("mcp").action(() => captureCommandEvent(0, "ok"));
      await program.parseAsync(["node", "mcpjam", "mcp"]);
      assert.equal(readFileSync(statePath, "utf8"), original);
      assert.deepEqual(
        recorder.events.map((e) => e.distinctId),
        choice === "enable" ? [winner] : [],
      );
      draw.saw(choice);
    },
    { everyCase: true, maxCases: 3 },
  );
  assert.deepEqual({ ...report.saw }, { enable: 1, disable: 1, corrupt: 1 });
});

test("failed eval uploads respect the command's telemetry settings without changing the environment", async () => {
  const original = process.env;
  let loads = 0;
  // The SDK loads Sentry lazily and caches it, so exercise enabled last.
  // Replace the optional module before any client or transport can start.
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier !== "@sentry/node") return nextResolve(specifier, context);
      loads++;
      return { url: "data:text/javascript,export {}", shortCircuit: true };
    },
  });
  try {
    process.env = cleanTelemetryEnv();
    for (const choice of ["flag", "disabled", "corrupt", "debug", "enabled"]) {
      const statePath = await createStatePath();
      if (choice === "disabled") setTelemetryEnabled(false, { statePath });
      if (choice === "corrupt") writeFileSync(statePath, "{");
      const program = new Command().name("mcpjam").option("--no-telemetry");
      const telemetry = initTelemetry(program, "0.0.0-test", {
        env: cleanTelemetryEnv({
          MCPJAM_TELEMETRY_DEBUG: choice === "debug" ? "1" : "0",
        }),
        statePath,
        createClient: createRecordingClient().createClient,
      });
      program.command("test").action(async () => {
        assert.equal(process.env.DO_NOT_TRACK, undefined);
        assert.equal(process.env.MCPJAM_TELEMETRY_DISABLED, undefined);
        const outcome = await uploadLocalEvalRun({
          suiteId: "fixture",
          suiteName: "Fixture",
          expectedIterations: 1,
          terminalStatus: "cancelled",
          results: [],
          serverNames: [],
          getAuth: async () => {
            throw new Error("fixture auth failed");
          },
        });
        assert.equal(outcome.status, "keptLocal");
        assert.equal(outcome.reason, "uploadFailed");
      });
      const flags = choice === "flag" ? ["--no-telemetry"] : [];
      await telemetry.run(() =>
        program.parseAsync(["node", "mcpjam", ...flags, "test"]),
      );
      assert.equal(loads, choice === "enabled" ? 1 : 0, choice);
    }
  } finally {
    process.env = original;
    hooks.deregister();
  }
});
