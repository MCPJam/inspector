import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkProperty } from "@mcpjam/testing/property";
import {
  installExitPaths,
  type ExitSignal,
} from "../src/lib/process-exit-paths.js";
import { exitInterrupted } from "../src/lib/telemetry.js";
import {
  cleanTelemetryEnv,
  createStatePath,
} from "./support/telemetry-harness.js";

function fakeProcess() {
  const signals = new EventEmitter();
  const raised: ExitSignal[] = [];
  return Object.assign(signals, {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    raised,
    raise: (signal: ExitSignal) => {
      raised.push(signal);
    },
  });
}

const failure = (code: string) => Object.assign(new Error(code), { code });

test("a signal quits only when no command listens for it", async () => {
  const { saw } = await checkProperty(
    (draw) => {
      const signal = draw.pick(["SIGINT", "SIGTERM"] as const);
      const listens = draw.pick(["none", "on", "once"] as const);
      const target = fakeProcess();
      const recorded: number[] = [];
      installExitPaths(target, async (exit, exitCode) => {
        recorded.push(exitCode!);
        exit!(exitCode!);
      });
      let heard = 0;
      if (listens !== "none") target[listens](signal, () => heard++);
      const code = signal === "SIGINT" ? 130 : 143;

      target.emit(signal, signal);
      if (listens === "none") {
        draw.saw("quit");
        assert.deepEqual(recorded, [code]);
        assert.deepEqual(target.raised, [signal]);
        // Its own listener is gone, so the raised signal kills the process.
        assert.equal(target.listenerCount(signal), 0);
        return;
      }
      draw.saw("left to the command");
      assert.equal(heard, 1);
      assert.deepEqual([recorded, target.raised], [[], []]);
      // A one-time listener is spent, so a repeat has to quit.
      target.emit(signal, signal);
      assert.deepEqual(target.raised, listens === "once" ? [signal] : []);
    },
    { runs: 60, seed: 1 },
  );
  assert.ok(saw.quit && saw["left to the command"]);
});

test("a closed reader is absorbed, stops a streaming command, and hides no other error", async () => {
  const { saw } = await checkProperty(
    (draw) => {
      const target = fakeProcess();
      installExitPaths(target, async () => {
        assert.fail("a closed pipe is not a signal");
      });
      const streaming = draw.pick([false, true]);
      let stopped = 0;
      if (streaming) target.on("SIGINT", () => stopped++);
      let closed = 0;
      for (const [name, code] of draw.list(5, () => [
        draw.pick(["stdout", "stderr"] as const),
        draw.pick(["EPIPE", "EIO", "ENOSPC"]),
      ] as const)) {
        const emit = () => target[name].emit("error", failure(code));
        if (code !== "EPIPE") {
          draw.saw("other error");
          assert.throws(emit, { code });
          continue;
        }
        emit();
        if (name === "stdout") closed++;
      }
      if (streaming && closed > 0) draw.saw("stopped");
      assert.equal(stopped, streaming && closed > 0 ? 1 : 0);
    },
    { runs: 200, seed: 1 },
  );
  assert.ok(saw.stopped && saw["other error"]);
});

test("exitInterrupted exits with the code of the signal", async () => {
  const codes: number[] = [];
  await exitInterrupted((code) => codes.push(code), 143);
  assert.deepEqual(codes, [143]);
});

const cli = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "dist",
  "index.js",
);

async function runBuilt(
  args: string[],
  options: {
    signalOnRequest?: ExitSignal;
    closeStdout?: boolean;
    env?: NodeJS.ProcessEnv;
  } = {},
) {
  // Accepts the request and never answers.
  let onRequest = () => {};
  const server = http.createServer(() => onRequest());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const directory = path.dirname(await createStatePath());
  const child = spawn(
    process.execPath,
    [cli, ...args.map((arg) => arg.replace("PORT", String(port)))],
    {
      env: cleanTelemetryEnv({
        HOME: directory,
        XDG_CACHE_HOME: directory,
        // Prints events to stderr instead of sending them.
        MCPJAM_TELEMETRY_DEBUG: "1",
        ...options.env,
      }),
      timeout: 30_000,
      killSignal: "SIGKILL",
    },
  );
  if (options.signalOnRequest) {
    onRequest = () => void child.kill(options.signalOnRequest);
  }
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  if (options.closeStdout) child.stdout.destroy();
  else child.stdout.resume();
  const [code, signal] = await new Promise<[number | null, string | null]>(
    (resolve) => child.on("close", (...result) => resolve(result)),
  );
  server.closeAllConnections();
  server.close();
  const events = [...stderr.matchAll(/telemetry debug: (.*)/g)]
    .map((match) => JSON.parse(match[1]!))
    .filter((event) => event.event === "cli_command")
    .map(({ properties }) => [properties.outcome, properties.exit_code]);
  return { code, signal, stderr, events };
}

const HANGING = ["tools", "list", "--url", "http://127.0.0.1:PORT/mcp"];

for (const [signal, exitCode] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const) {
  test(
    `${signal} on an ordinary command is counted, unless opted out`,
    { skip: process.platform === "win32" },
    async () => {
      const args = [...HANGING, "--timeout", "60000"];
      const counted = await runBuilt(args, { signalOnRequest: signal });
      assert.equal(counted.signal, signal);
      assert.deepEqual(counted.events, [["interrupted", exitCode]]);

      const optedOut = await runBuilt(args, {
        signalOnRequest: signal,
        env: { DO_NOT_TRACK: "1" },
      });
      assert.equal(optedOut.signal, signal);
      assert.deepEqual(optedOut.events, []);
    },
  );
}

test("an HTTP server that never answers times out", async () => {
  const run = await runBuilt([...HANGING, "--timeout", "1000"]);
  assert.equal(run.code, 1);
  assert.deepEqual(run.events, [["error", 1]]);
});

test("closing stdout early keeps the exit code the event reports", async () => {
  const run = await runBuilt(
    ["server", "probe", "--url", "http://127.0.0.1:1/mcp"],
    { closeStdout: true },
  );
  assert.doesNotMatch(run.stderr, /EPIPE/);
  assert.equal(run.code, 1);
  assert.deepEqual(run.events, [["check_failed", 1]]);
});
