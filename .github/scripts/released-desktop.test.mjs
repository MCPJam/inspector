import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { EventEmitter, once } from "node:events";
import {
  directorySize,
  rendererAtFailure,
  stageReader,
} from "./released-desktop-stages.mjs";
// The same runner exported by @mcpjam/testing/property, before npm install.
import { checkProperty, PropertyFailure } from "../../testing/src/property.ts";

import {
  publishedAsset,
  assertHostedRunner,
  verifyDigest,
  checkReadiness,
  startupObserver,
  waitForRenderer,
  desktopEnvironment,
} from "./released-desktop.mjs";

const digest =
  "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const mac = "MCPJam.Inspector-stapled.zip";
const win = "mcpjam-inspector-3.37.0-full.nupkg";
const release = {
  tag_name: "v3.37.0",
  draft: false,
  prerelease: false,
  assets: [mac, win, "MCPJam-Inspector-Setup.exe"].map((name) => ({
    name,
    digest,
  })),
};

test("requires the published stable version and the platform's full package", () => {
  assert.equal(publishedAsset(release, "3.37.0", "darwin").name, mac);
  assert.equal(publishedAsset(release, "3.37.0", "win32").name, win);
  assert.throws(() => publishedAsset(release, "3.37.0", "linux"));
  assert.throws(() => publishedAsset(release, "3.37.1", "win32"));
  assert.throws(() => publishedAsset(release, "../3.37.0", "win32"));
  for (const fields of [
    { draft: true },
    { prerelease: true },
    { assets: [] },
    { assets: [{ name: win }] },
    { assets: [...release.assets, { name: win, digest }] },
  ])
    assert.throws(() =>
      publishedAsset({ ...release, ...fields }, "3.37.0", "win32"),
    );
});

test("a changed byte stops the check before extraction", () => {
  assert.doesNotThrow(() => verifyDigest(Buffer.from("abc"), digest));
  assert.throws(() => verifyDigest(Buffer.from("abd"), digest));
});

test("never starts a stock desktop app on developer or self-hosted machines", () => {
  const job = {
    GITHUB_ACTIONS: "true",
    GITHUB_REF: "refs/heads/main",
    RUNNER_ENVIRONMENT: "github-hosted",
    GITHUB_REPOSITORY: "MCPJam/inspector",
    GITHUB_EVENT_NAME: "workflow_dispatch",
  };
  assert.doesNotThrow(() => assertHostedRunner(job));
  for (const key of Object.keys(job)) {
    assert.throws(() => assertHostedRunner({ ...job, [key]: "self-hosted" }));
  }
  const env = desktopEnvironment(
    {
      GH_TOKEN: "private",
      PATH: "tools",
      MCPJAM_INSPECTOR_VERSION: "fake",
      NODE_OPTIONS: "private",
      HOME: "private",
    },
    "temporary",
    32000,
  );
  assert.equal(env.SERVER_PORT, "32000");
  assert.equal(env.MCPJAM_SERVER_PORT_PINNED, "1");
  assert.equal(env.DO_NOT_TRACK, "1");
  assert.equal(env.HOME, "temporary");
  assert.doesNotMatch(JSON.stringify(env), /private|fake/);
});

test("a live backend alone is not a connected renderer", () => {
  const ready = { status: "ok", version: "3.37.0", hasActiveClient: true };
  assert.equal(checkReadiness(ready, "3.37.0"), true);
  assert.equal(
    checkReadiness({ ...ready, hasActiveClient: false }, "3.37.0"),
    false,
  );
  assert.equal(
    checkReadiness({ ...ready, hasActiveClient: "true" }, "3.37.0"),
    false,
  );
  assert.throws(() => checkReadiness(ready, "3.37.1"));
  assert.throws(() => checkReadiness({ ...ready, status: "failed" }, "3.37.0"));
});

function continuity(create) {
  return (draw) => {
    const samples = Array.from({ length: 6 }, () => draw.pick([false, true]));
    const observe = create("3.37.0");
    let run = 0;
    let completed = false;
    for (const [index, active] of samples.entries()) {
      run = active ? run + 1 : 0;
      const now = 500 * (index + 1);
      const result = observe(
        { status: "ok", version: "3.37.0", hasActiveClient: active },
        now,
      );
      if (run === 5) {
        assert.deepEqual(result, {
          healthyAt: 500,
          connectedAt: now - 2000,
          observedMs: now,
        });
        completed = true;
        break;
      }
      assert.equal(result, undefined);
    }
    draw.saw(completed ? "connected" : "waiting");
  };
}

test("a transient subscription cannot hide a stalled window", async () => {
  const options = { everyCase: true, maxCases: 64 };
  const result = await checkProperty(continuity(startupObserver), options);
  assert.equal(result.cases, 64);
  assert.deepEqual({ ...result.saw }, { connected: 3, waiting: 61 });
  for (const mutant of [() => () => undefined, () => () => ({})]) {
    const failure = await checkProperty(continuity(mutant), options).catch(
      (error) => error,
    );
    assert.ok(failure instanceof PropertyFailure);
    await assert.rejects(
      checkProperty(continuity(mutant), { replay: failure.replay }),
      PropertyFailure,
    );
  }
});

test("two slow health responses do not establish five connected samples", () => {
  const observe = startupObserver("3.37.0");
  const active = { status: "ok", version: "3.37.0", hasActiveClient: true };
  assert.equal(observe(active, 0), undefined);
  assert.equal(observe(active, 2500), undefined);
});

test("the native poller waits through a renderer reconnect on loopback", async (t) => {
  let polls = 0;
  const server = createServer((req, res) => {
    assert.equal(req.url, "/health");
    polls++;
    res.end(
      JSON.stringify({
        status: "ok",
        version: "3.37.0",
        hasActiveClient: polls !== 2,
      }),
    );
  });
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const child = { exitCode: null, signalCode: null };
  const { port } = server.address();
  const result = await waitForRenderer(
    port,
    "3.37.0",
    child,
    performance.now(),
  );
  assert.ok(polls >= 7);
  assert.ok(result.observedMs - result.connectedAt >= 2000);
  assert.ok(result.connectedAt > result.healthyAt);
  await assert.rejects(
    waitForRenderer(port, "3.37.1", child, performance.now()),
    /Unexpected embedded server version/,
  );
  child.exitCode = 1;
  await assert.rejects(
    waitForRenderer(port, "3.37.0", child, performance.now()),
    /Desktop exited early/,
  );
});

test("the final health body must arrive before the startup deadline", async (t) => {
  let now;
  let delay;
  const timeouts = [];
  t.mock.method(performance, "now", () => now);
  t.mock.method(AbortSignal, "timeout", (ms) => {
    timeouts.push(ms);
    return new AbortController().signal;
  });
  t.mock.method(globalThis, "fetch", async () => ({
    status: 200,
    async json() {
      if (timeouts.length === 5) now += delay;
      return { status: "ok", version: "3.37.0", hasActiveClient: true };
    },
  }));
  const result = await checkProperty(
    async (draw) => {
      now = 87_000;
      delay = draw.pick([2000, 500, 500.1, 499, 0]);
      timeouts.length = 0;
      const child = { exitCode: null, signalCode: null };
      const startup = waitForRenderer(1234, "3.37.0", child, 0, async (ms) => {
        now += ms;
      });
      if (delay >= 500) {
        draw.saw("expired");
        await assert.rejects(
          startup,
          /Renderer never held an active subscription/,
        );
      } else {
        draw.saw("ready");
        assert.equal((await startup).observedMs, 89_500 + delay);
      }
      assert.deepEqual(timeouts, [2500, 2000, 1500, 1000, 500]);
    },
    { everyCase: true, maxCases: 5 },
  );
  assert.equal(result.cases, 5);
  assert.deepEqual({ ...result.saw }, { expired: 3, ready: 2 });
});

test("a late wake-up never starts another health request", async (t) => {
  let now = 89_850;
  t.mock.method(performance, "now", () => now);
  const request = t.mock.method(globalThis, "fetch", () =>
    assert.fail("late request"),
  );
  const child = { exitCode: null, signalCode: null };
  await assert.rejects(
    waitForRenderer(1234, "3.37.0", child, 0, async (ms) => {
      now += ms + 1;
    }),
    /Embedded server never became healthy/,
  );
  assert.equal(request.mock.callCount(), 0);
});

test("macOS failure evidence distinguishes no client, loss and late activity", async (t) => {
  let now;
  let sequence;
  t.mock.method(performance, "now", () => now);
  t.mock.method(globalThis, "fetch", async () => ({
    status: 200,
    async json() {
      return {
        status: "ok",
        version: "3.37.0",
        hasActiveClient: sequence.shift(),
      };
    },
  }));
  for (const [states, expected] of [
    [[false, false], "never_active"],
    [[true, false], "disconnected"],
    [[false, true], "active_too_briefly"],
  ]) {
    now = 88_500;
    sequence = states;
    const observed = [];
    await assert.rejects(
      waitForRenderer(
        1,
        "3.37.0",
        { exitCode: null, signalCode: null },
        0,
        async (ms) => {
          now += ms;
        },
        (stage) => observed.push(stage),
      ),
      /Renderer never held an active subscription/,
    );
    assert.equal(observed.at(-1), expected);
  }
});

function boundedOutput(reader) {
  return (draw) => {
    const [input, label] = draw.pick([
      ["MCPJam Electron app ready", "main_ready"],
      ["Failed to initialize app:", "main_init_error"],
      ["Failed to show startup failure dialog; quitting silently:", "dialog_error"],
      ["Unable to load preload script:", "preload_error"],
      ["ENAMETOOLONG", "path_too_long"],
      ["errSecInteractionNotAllowed", "keychain_interaction_denied"],
      ["SecKeychainFindGenericPassword failed", "keychain_lookup_failed"],
      ["Keychain lookup failed", "keychain_lookup_failed"],
      ["Keychain add failed", "keychain_add_failed"],
      ["SENSITIVE", ""],
    ]);
    const chunkSize = draw.pick([1, 2, 7, 128]);
    const repetitions = draw.pick([1, 3]);
    const output = new EventEmitter();
    const read = reader(output);
    const bytes = Buffer.from(
      (
        "🚨 private://user?token=SENSITIVE\n" +
        input +
        " private@example.invalid"
      ).repeat(repetitions),
    );
    for (let i = 0; i < bytes.length; i += chunkSize)
      output.emit("data", bytes.subarray(i, i + chunkSize));
    assert.deepEqual(read(), label ? [label] : []);
    draw.saw(label ? "recognized" : "ignored");
  };
}
test("only fixed hints survive arbitrary chunking, unrelated text and repeated secrets", async () => {
  const options = { everyCase: true, maxCases: 80 };
  const pass = await checkProperty(boundedOutput(stageReader), options);
  assert.equal(pass.cases, 80);
  assert.equal(pass.skipped, 0);
  assert.deepEqual({ ...pass.saw }, { recognized: 72, ignored: 8 });
  for (const broken of [() => () => [], () => () => ["SENSITIVE"]]) {
    const failure = await checkProperty(boundedOutput(broken), options).catch(
      (e) => e,
    );
    assert.ok(failure instanceof PropertyFailure);
    await assert.rejects(
      checkProperty(boundedOutput(broken), { replay: failure.replay }),
      PropertyFailure,
    );
    await checkProperty(boundedOutput(stageReader), { replay: failure.replay });
  }
});

test("stream limits and pipe errors are bounded and isolated", () => {
  const out = new EventEmitter();
  const err = new EventEmitter();
  const readOut = stageReader(out);
  const readErr = stageReader(err);
  out.emit("data", Buffer.from("MCPJam Electron "));
  err.emit("data", Buffer.from("app ready"));
  out.emit("data", Buffer.alloc(256 * 1024, 0));
  out.emit("data", Buffer.from("MCPJam Electron app ready"));
  err.emit("error", new Error("private"));
  assert.deepEqual(readOut(), ["scan_limit"]);
  assert.deepEqual(readErr(), ["pipe_error"]);
  assert.equal(directorySize("a".repeat(63)), "under_64");
  assert.equal(directorySize("é".repeat(32)), "64_to_95");
  assert.equal(directorySize("é".repeat(48)), "96_or_more");
});

test("renderer presence uses an output-free parent-scoped process check", () => {
  const live = { exitCode: null, signalCode: null, pid: 12 };
  for (const [status, expected] of [
    [0, "present"],
    [1, "absent"],
    [2, "unknown"],
    [null, "unknown"],
  ]) {
    assert.equal(
      rendererAtFailure(live, (bin, args, opts) => {
        assert.equal(bin, "/usr/bin/pgrep");
        assert.deepEqual(args.slice(0, 3), ["-P", "12", "-f"]);
        assert.ok(args[3].includes("--type=renderer"));
        assert.deepEqual(opts, { stdio: "ignore", env: {}, timeout: 1000 });
        return { status, stderr: "private" };
      }),
      expected,
    );
  }
  for (const fields of [
    { pid: -1 },
    { pid: 0 },
    { exitCode: 0 },
    { signalCode: "SIGTERM" },
  ]) {
    assert.equal(
      rendererAtFailure({ ...live, ...fields }, () =>
        assert.fail("invalid pid or exited child"),
      ),
      "unknown",
    );
  }
});

test("an earlier inactive sample cannot turn a health error into a blank startup timeout", async (t) => {
  const { watchLaunch } = await import("./released-desktop.mjs");
  const { shouldInspectBlankStartup } =
    await import("./released-desktop-stages.mjs");
  let now;
  let next;
  t.mock.method(performance, "now", () => now);
  t.mock.method(globalThis, "fetch", () => next());
  const pass = await checkProperty(
    async (draw) => {
      const outcome = draw.pick([
        "timeout",
        "late_timeout",
        "bad_body",
        "bad_status",
        "deadline",
        "fractional",
      ]);
      const expired = outcome === "deadline" || outcome === "fractional";
      now = 0;
      let requests = 0;
      let subscription;
      const healthError = new Error(
        "Renderer never held an active subscription",
      );
      next = async () => {
        requests++;
        if (requests > 1) {
          if (outcome === "late_timeout") now = 90_000;
          if (outcome === "timeout" || outcome === "late_timeout")
            throw healthError;
          if (outcome === "bad_status") return { status: 502 };
        }
        return {
          status: 200,
          async json() {
            if (requests > 1 && outcome === "bad_body") throw healthError;
            return { status: "ok", version: "3.39.0", hasActiveClient: false };
          },
        };
      };
      const child = {
        exitCode: null,
        signalCode: null,
        kill: () => true,
        stdio: [],
      };
      const probes = [];
      const run = () =>
        watchLaunch(
          { child, exited: Promise.resolve(true) },
          () =>
            waitForRenderer(
              1234,
              "3.39.0",
              child,
              0,
              async (ms) => {
                now += ms;
                if (outcome === "fractional" && now === 1000) now = 89_999.5;
              },
              (state) => {
                subscription = state;
              },
            ),
          async (error) => {
            const blank = shouldInspectBlankStartup(
              "scope_blank",
              subscription,
              child,
              error,
            );
            if (blank) probes.push("hints");
            return blank;
          },
          () => probes.push("compare"),
        );
      await assert.rejects(run, (error) => {
        if (expired)
          return error !== healthError && error.message === healthError.message;
        if (outcome === "bad_status") return error.code === "ERR_ASSERTION";
        return error === healthError;
      });
      assert.equal(subscription, "never_active");
      if (expired) assert.equal(now, 90_000);
      assert.equal(
        requests,
        outcome === "deadline" ? 179 : outcome === "fractional" ? 1 : 2,
      );
      assert.deepEqual(probes, expired ? ["hints", "compare"] : []);
      draw.saw(probes.length ? "eligible" : "skipped");
    },
    { everyCase: true, maxCases: 6 },
  );
  assert.equal(pass.cases, 6);
  assert.deepEqual({ ...pass.saw }, { eligible: 2, skipped: 4 });
});
