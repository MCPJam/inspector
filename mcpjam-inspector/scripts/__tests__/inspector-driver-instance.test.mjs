import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createServer } from "node:net";
import { computeInstancePorts } from "../../bin/runtime-profile.mjs";

// DRIVER_HOME is read from the home directory at import, so point it at a
// scratch directory before the module loads.
const home = mkdtempSync(join(tmpdir(), "driver-home-"));
process.env.HOME = home;
process.env.USERPROFILE = home;
after(() => rmSync(home, { recursive: true, force: true }));
const {
  ensureDriverHome,
  isAlive,
  processStartTime,
  startInstance,
  statePath,
  stopInstance,
} = await import("../lib/inspector-driver-instance.mjs");

const INSPECTOR_DIR = join(home, "checkout");

function spawnSleeper() {
  return spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], {
    detached: true,
    stdio: "ignore",
  });
}

// A port nothing listens on, so the port wait ends at once. Not a fixed low
// port: Linux refuses those to an ordinary user, which reads as "in use".
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const FREE_PORT = probe.address().port;
probe.close();
await once(probe, "close");

function writeState(pid, processStart, extra = {}) {
  ensureDriverHome();
  writeFileSync(
    statePath(INSPECTOR_DIR),
    JSON.stringify({
      pid,
      processStart,
      instance: 0,
      ports: { client: FREE_PORT, server: FREE_PORT },
      baseUrl: `http://localhost:${FREE_PORT}`,
      token: "t",
      ...extra,
    }),
    { mode: 0o600 },
  );
}

/** A start time that is "t0" while `pid` is alive, as the OS would report. */
const liveStartTime = (pid) => (isAlive(pid) ? "t0" : null);

async function listenOn(port) {
  const server = createServer();
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return server;
}

test("the OS start time names one live process and nothing once it exits", async () => {
  const first = processStartTime(process.pid);
  assert.ok(first);
  assert.equal(processStartTime(process.pid), first);
  const child = spawnSleeper();
  child.kill();
  await once(child, "exit");
  assert.equal(processStartTime(child.pid), null);
});

test("stop kills the recorded process when its start time matches", async () => {
  const child = spawnSleeper();
  writeState(child.pid, "t0");
  const exited = once(child, "exit");
  await stopInstance({
    inspectorDir: INSPECTOR_DIR,
    log: () => {},
    startTimeOf: liveStartTime,
  });
  await exited;
  assert.equal(existsSync(statePath(INSPECTOR_DIR)), false);
});

test("stop leaves a reused pid alone and clears the stale record", async (t) => {
  const child = spawnSleeper();
  t.after(() => child.kill());
  writeState(child.pid, "t0");
  const lines = [];
  await stopInstance({
    inspectorDir: INSPECTOR_DIR,
    log: (line) => lines.push(line),
    startTimeOf: () => "t1",
  });
  assert.equal(isAlive(child.pid), true);
  assert.equal(existsSync(statePath(INSPECTOR_DIR)), false);
  assert.match(lines.join("\n"), /cleared the record without stopping/);
});

test("stop keeps the record when it cannot read the start time", async (t) => {
  const child = spawnSleeper();
  t.after(() => child.kill());
  writeState(child.pid, "t0");
  await assert.rejects(
    stopInstance({
      inspectorDir: INSPECTOR_DIR,
      log: () => {},
      startTimeOf: () => {
        throw new Error("lookup failed");
      },
    }),
    /lookup failed/,
  );
  assert.equal(isAlive(child.pid), true);
  assert.equal(existsSync(statePath(INSPECTOR_DIR)), true);
});

test("start refuses while the recorded launcher is still running", async () => {
  writeState(process.pid, "t0");
  await assert.rejects(
    startInstance({
      inspectorDir: INSPECTOR_DIR,
      instance: 0,
      log: () => {},
      startTimeOf: () => "t0",
    }),
    /already has a driver instance/,
  );
  assert.equal(existsSync(statePath(INSPECTOR_DIR)), true);
});

test("start clears a stale record and carries on", async () => {
  writeState(process.pid, "t0");
  const lines = [];
  // An invalid instance stops the launch at its first step after the check.
  await assert.rejects(
    startInstance({
      inspectorDir: INSPECTOR_DIR,
      instance: -1,
      log: (line) => lines.push(line),
      startTimeOf: () => "t1",
    }),
    /non-negative integer/,
  );
  assert.equal(existsSync(statePath(INSPECTOR_DIR)), false);
  assert.match(lines.join("\n"), /cleared the record/);
});

test("stop keeps the record while the launcher is still running", async (t) => {
  const child = spawnSleeper();
  t.after(() => child.kill());
  writeState(child.pid, "t0");
  await assert.rejects(
    stopInstance({
      inspectorDir: INSPECTOR_DIR,
      log: () => {},
      // The OS keeps reporting the launcher, as when a kill is refused.
      startTimeOf: () => "t0",
      timeoutMs: 600,
    }),
    /still running; kept the record/,
  );
  assert.equal(existsSync(statePath(INSPECTOR_DIR)), true);
});

test("stop waits on the worker port only when the launch ran the worker", async (t) => {
  const busy = await listenOn(0);
  t.after(() => busy.close());
  const port = busy.address().port;
  const ports = {
    client: FREE_PORT,
    server: FREE_PORT,
    worker: port,
    debugger: FREE_PORT,
  };
  for (const worker of [false, true]) {
    const child = spawnSleeper();
    t.after(() => child.kill());
    writeState(child.pid, "t0", { ports, worker });
    const stop = stopInstance({
      inspectorDir: INSPECTOR_DIR,
      log: () => {},
      startTimeOf: liveStartTime,
      timeoutMs: 1_000,
    });
    if (worker) {
      await assert.rejects(stop, new RegExp(`worker :${port} still in use`));
    } else {
      await stop;
    }
    assert.equal(existsSync(statePath(INSPECTOR_DIR)), false);
  }
});

test("an explicit instance whose port is taken is refused before launching", async (t) => {
  const instance = 41;
  const busy = await listenOn(computeInstancePorts(instance).client);
  t.after(() => busy.close());
  const inspectorDir = join(home, "checkout-ports");
  await assert.rejects(
    startInstance({
      inspectorDir,
      instance,
      log: () => {},
      startTimeOf: () => "t0",
    }),
    /Instance 41 has client :\d+ in use/,
  );
  assert.equal(existsSync(statePath(inspectorDir)), false);
});

test("a second start for the same checkout waits for no one and refuses", async () => {
  const inspectorDir = join(home, "checkout-lock");
  ensureDriverHome();
  const lock = statePath(inspectorDir).replace(/\.json$/, ".lock");
  writeFileSync(lock, JSON.stringify({ pid: process.pid, processStart: "t0" }));
  await assert.rejects(
    startInstance({
      inspectorDir,
      instance: -1,
      log: () => {},
      startTimeOf: () => "t0",
    }),
    /already starting this checkout's instance/,
  );
  assert.equal(existsSync(lock), true);
  // A lock whose holder has gone is taken over, and released afterwards.
  await assert.rejects(
    startInstance({
      inspectorDir,
      instance: -1,
      log: () => {},
      startTimeOf: () => "t1",
    }),
    /non-negative integer/,
  );
  assert.equal(existsSync(lock), false);
});

test("two starts that find the same dead lock holder cannot both win", async (t) => {
  const inspectorDir = join(home, "checkout-race");
  const instance = 42;
  const busy = await listenOn(computeInstancePorts(instance).client);
  t.after(() => busy.close());
  ensureDriverHome();
  const lock = statePath(inspectorDir).replace(/\.json$/, ".lock");
  const deadPid = 999_999_999;
  writeFileSync(lock, JSON.stringify({ pid: deadPid, processStart: "t0" }));
  const start = (startTimeOf) =>
    startInstance({ inspectorDir, instance, log: () => {}, startTimeOf });
  const startTimeOf = (pid) => (pid === deadPid ? null : "t0");
  let faster;
  // The faster start takes the lock over while the slower one is still
  // deciding that its holder is dead.
  const slower = start((pid) => {
    if (pid === deadPid && !faster) {
      faster = start(startTimeOf);
      faster.catch(() => {});
    }
    return startTimeOf(pid);
  });
  await assert.rejects(slower, /already starting this checkout's instance/);
  // The winner gets past the lock and is stopped by the busy port.
  await assert.rejects(faster, /Instance 42 has client :\d+ in use/);
  assert.equal(existsSync(lock), false);
  assert.equal(existsSync(`${lock}.takeover`), false);
});

test(
  "a failed start keeps the record until its launcher has exited",
  { skip: process.platform === "win32" && "taskkill /F cannot be ignored" },
  async (t) => {
    const inspectorDir = join(home, "checkout-failed");
    mkdirSync(inspectorDir);
    const npmCli = join(home, "npm-cli.js");
    const marker = join(home, "launcher-ready");
    const before = process.env.npm_execpath;
    process.env.npm_execpath = npmCli;
    t.after(() => {
      if (before === undefined) delete process.env.npm_execpath;
      else process.env.npm_execpath = before;
    });
    const failStart = async (onSigterm) => {
      rmSync(marker, { force: true });
      writeFileSync(
        npmCli,
        `process.on("SIGTERM", () => { ${onSigterm} });
         setTimeout(() => {}, 60_000);
         require("node:fs").writeFileSync(${JSON.stringify(marker)}, "");`,
      );
      let pid;
      let message;
      await assert.rejects(
        startInstance({
          inspectorDir,
          log: () => {},
          timeoutSeconds: 1,
          stopTimeoutMs: 3_000,
          startTimeOf: (of) => {
            if (of !== process.pid && pid === undefined) {
              pid = of;
              t.after(() => isAlive(pid) && process.kill(pid, "SIGKILL"));
              // Only signal a launcher whose handler is installed.
              const deadline = Date.now() + 20_000;
              const cell = new Int32Array(new SharedArrayBuffer(4));
              while (!existsSync(marker) && Date.now() < deadline) {
                Atomics.wait(cell, 0, 0, 20);
              }
            }
            return liveStartTime(of);
          },
        }),
        (error) => {
          message = error.message;
          return /Not ready after 1s/.test(message);
        },
      );
      return { pid, message };
    };

    const slow = await failStart("setTimeout(() => process.exit(), 700)");
    assert.equal(isAlive(slow.pid), false);
    assert.match(slow.message, /Stopped pid/);
    assert.equal(existsSync(statePath(inspectorDir)), false);

    const stuck = await failStart("");
    assert.match(stuck.message, /still running.*Kept the record/);
    const state = JSON.parse(readFileSync(statePath(inspectorDir), "utf8"));
    assert.equal(state.pid, stuck.pid);
  },
);
