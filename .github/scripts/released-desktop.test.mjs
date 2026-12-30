import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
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
