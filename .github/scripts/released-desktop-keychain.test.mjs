import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import test from "node:test";
import { join } from "node:path";
// The same runner as @mcpjam/testing/property, before installing dependencies.
import { checkProperty, PropertyFailure } from "../../testing/src/property.ts";
import { fixtureSource, prepareKeychain } from "./released-desktop-keychain.mjs";
import { verifyLaunch, watchLaunch, withScratch } from "./released-desktop.mjs";

const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "MCPJam/inspector",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_WORKFLOW_REF:
    "MCPJam/inspector/.github/workflows/released-desktop.yml@refs/heads/main",
  RUNNER_ENVIRONMENT: "github-hosted",
  RUNNER_OS: "macOS",
  PREPARE_MAC_KEYCHAIN: "true",
  INSPECT_RENDERER: "true",
  GH_TOKEN: "NEVER_FORWARD",
};

const dir = "/private/tmp/mj-aBcd12";
const relativeFile = "Library/Keychains/login.keychain-db";

test(
  "failed setup deletes only the reference creation returned",
  {
    skip: process.platform !== "darwin",
  },
  async () => {
    // Run only the post-creation decisions, with an integer standing in for
    // the owned reference. Return each exit code to the test instead of exiting.
    const [, tail] = fixtureSource.split(
      "guard result == errSecSuccess, let fixture = created else { exit(13) }\n",
    );
    assert.ok(tail);
    assert.doesNotMatch(tail, /import|SecKeychain(?!Delete)|[."']/);
    const code = `
func check(_ path: Int32, _ selected: Int32, _ removal: Int32) {
  let fixture = 73
  let errSecSuccess: Int32 = 0
  var deleted = [Int]()
  var lookups = 0
  func pathStatus(_ key: Int) -> Int32 { return key == fixture ? path : -1 }
  func defaultStatus() -> Int32 { lookups += 1; return selected }
  func SecKeychainDelete(_ key: Int) -> Int32 { deleted.append(key); return removal }
  func setup() -> Int32 {
    ${tail.replaceAll(/exit\((\w+)\)/g, "return $1")}
  }
  let result = setup()
  print(result, lookups, deleted)
}
`;
    const inputs = [];
    const expected = [];
    const result = await checkProperty(
      (draw) => {
        const path = draw.pick([22, 23, 0]);
        const selected = draw.pick([0, 20, 25]);
        const removal = draw.pick([0, 1]);
        const failure = path || selected;
        inputs.push(`check(${path}, ${selected}, ${removal})`);
        expected.push(
          `${failure && removal ? 15 : failure} ${path ? 0 : 1} ${failure ? "[73]" : "[]"}`,
        );
        draw.saw(failure ? "cleanup" : "keep");
      },
      { everyCase: true, maxCases: 18 },
    );
    assert.deepEqual({ ...result.saw }, { cleanup: 16, keep: 2 });
    const home = mkdtempSync("/private/tmp/fixture-check-");
    try {
      const run = spawnSync(
        "/usr/bin/swift",
        ["-e", code + inputs.join("\n")],
        {
          cwd: home,
          env: {
            HOME: home,
            CFFIXED_USER_HOME: home,
            TMPDIR: home,
            CLANG_MODULE_CACHE_PATH: home,
          },
          timeout: 60000,
          encoding: "utf8",
        },
      );
      assert.equal(run.status, 0, "synthetic Swift fixture failed to run");
      assert.deepEqual(run.stdout.trim().split("\n"), expected);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  },
);

test("a hosted Mac with no default keychain exercises the signed build without a mock", async () => {
  const events = [];
  let ready = false;
  const result = await verifyLaunch(
    { platform: "darwin", env, dir },
    async ({ args, comparison }) => {
      assert.equal(ready, true, "runner has no default keychain at startup");
      assert.equal(comparison, false);
      assert.ok(!args.includes("--use-mock-keychain"));
      events.push("launch");
      return { subscribed: true };
    },
    () => assert.fail("unneeded comparison"),
    (x) => events.push(x),
    (home) => {
      assert.equal(home, join(dir, "home"));
      ready = true;
      return { state: "temporary" };
    },
  );
  assert.deepEqual(result, { subscribed: true });
  assert.deepEqual(events, [
    { event: "mac_runner_keychain", state: "temporary", disposal: "runner" },
    "launch",
  ]);
});

function launchCases(verify) {
  return async (draw) => {
    const platform = draw.pick(["darwin", "win32"]);
    const requested = draw.pick(["true", "false", undefined]);
    const inspect = draw.pick(["true", "false"]);
    const guard = draw.pick([
      "valid",
      "wrong workflow",
      "wrong OS",
      "wrong directory",
    ]);
    const outcome = draw.pick(["started", "failed", "blank"]);
    const state = draw.pick(["existing", "temporary"]);
    const runtime = {
      ...env,
      INSPECT_RENDERER: inspect,
      PREPARE_MAC_KEYCHAIN: requested,
      ...(guard === "wrong workflow" && { GITHUB_WORKFLOW_REF: "unknown" }),
      ...(guard === "wrong OS" && { RUNNER_OS: "Linux" }),
    };
    const calls = [];
    const original = new Error("timeout");
    const active = platform === "darwin" && requested === "true";
    const refused = active && (inspect !== "true" || guard !== "valid");
    const invoke = () =>
      verify(
        {
          platform,
          env: runtime,
          dir: guard === "wrong directory" ? "/tmp" : dir,
        },
        async ({ comparison, args }, blank) => {
          calls.push(comparison ? "mock" : "primary");
          assert.equal(args.includes("--use-mock-keychain"), comparison);
          if (comparison || outcome === "started") return 42;
          if (outcome === "blank") blank();
          throw original;
        },
        () => "43.8.3",
        ({ event }) => calls.push(event),
        () => {
          calls.push("setup");
          return { state };
        },
      );
    if (refused) {
      await assert.rejects(invoke(), /hosted Mac diagnostic workflow/);
      assert.deepEqual(calls, []);
      draw.saw("refused");
      return;
    }
    if (outcome === "started") assert.equal(await invoke(), 42);
    else await assert.rejects(invoke(), (e) => e === original);
    const compare =
      !(active && state === "temporary") &&
      platform === "darwin" &&
      inspect === "true" &&
      outcome === "blank";
    assert.deepEqual(calls, [
      ...(active ? ["setup", "mac_runner_keychain"] : []),
      "primary",
      ...(compare ? ["mock", "mac_mock_keychain_comparison"] : []),
    ]);
    draw.saw(active ? "prepared" : "unchanged");
  };
}

test("preparation is opt-in, precedes startup, and cannot mask a failure", async () => {
  const opts = { everyCase: true, maxCases: 288 };
  const out = await checkProperty(launchCases(verifyLaunch), opts);
  assert.equal(out.cases, 288);
  assert.deepEqual(
    { ...out.saw },
    { prepared: 6, refused: 42, unchanged: 240 },
  );
  for (const broken of [
    (config, ...rest) =>
      verifyLaunch(
        { ...config, env: { ...config.env, PREPARE_MAC_KEYCHAIN: "false" } },
        ...rest,
      ),
    (...args) => verifyLaunch(...args).catch(() => 42),
  ]) {
    const fail = await checkProperty(launchCases(broken), opts).catch((e) => e);
    assert.ok(fail instanceof PropertyFailure);
    const replay = { replay: fail.replay };
    await assert.rejects(
      checkProperty(launchCases(broken), replay),
      PropertyFailure,
    );
    await checkProperty(launchCases(verifyLaunch), replay);
  }
});

test("a local or self-hosted run cannot prepare a keychain", async () => {
  for (const change of [
    { RUNNER_ENVIRONMENT: "self-hosted" },
    { GITHUB_ACTIONS: undefined },
    { GITHUB_EVENT_NAME: "push" },
    { GITHUB_REF: "refs/heads/test" },
    { GITHUB_REPOSITORY: "other/inspector" },
  ]) {
    await assert.rejects(
      verifyLaunch(
        { platform: "darwin", env: { ...env, ...change }, dir },
        assert.fail,
        assert.fail,
        assert.fail,
        assert.fail,
      ),
      /disposable hosted/,
    );
  }
});

test("only a new regular file confirmed in a fresh process can supply a fixture", async () => {
  const result = await checkProperty(
    (draw) => {
      const setup = draw.pick([0, 10, 11, 12, 13, 14, 1, null]);
      const verify = draw.pick([0, 1, null]);
      const regular = draw.pick([true, false]);
      const home = join(dir, "home");
      const events = [];
      const stat = (file) => {
        assert.equal(file, join(home, relativeFile));
        return { isFile: () => regular };
      };
      const run = (bin, args, options) => {
        assert.equal(options.stdio, "ignore");
        assert.ok(options.timeout > 0 && options.timeout <= 60000);
        assert.equal(bin, "/usr/bin/swift");
        const phase = events.length ? "verify" : "prepare";
        assert.deepEqual(options.env, { HOME: home, PHASE: phase });
        assert.equal(args[0], "-e");
        events.push(phase);
        return {
          status: phase === "verify" ? verify : setup,
          stdout: "PRIVATE",
          stderr: "PRIVATE",
        };
      };
      function attempt() {
        const fixture = prepareKeychain(home, run, stat, () => {});
        assert.equal(fixture.close, undefined);
        return fixture.state;
      }
      if (setup === 10) assert.equal(attempt(), "existing");
      else if (setup === 0 && verify === 0 && regular)
        assert.equal(attempt(), "temporary");
      else
        assert.throws(
          attempt,
          (e) => e instanceof Error && !e.message.includes("PRIVATE"),
        );
      assert.deepEqual(events, [
        "prepare",
        ...(setup === 0 && regular ? ["verify"] : []),
      ]);
      draw.saw(setup === 0 ? "created" : "creation unconfirmed");
    },
    { everyCase: true, maxCases: 48 },
  );
  assert.equal(result.cases, 48);
  assert.deepEqual({ ...result.saw }, { created: 6, "creation unconfirmed": 42 });
});

test("the fresh process must see the private default before launch", async () => {
  const reasons = [
    [20, "missing_default"],
    [21, "lookup_failed"],
    [22, "path_unreadable"],
    [23, "different_default"],
    [24, "status_failed"],
    [25, "locked"],
    [26, "permission_missing"],
    [null, "verify_failed"],
    [1, "verify_failed"],
    [0, "ready"],
  ];
  const check = async (draw) => {
    const [status, reason] = draw.pick(reasons);
    const checkAt = draw.pick(["verify", "prepare"]);
    const events = [];
    let source;
    const home = join(dir, "home");
    const run = (bin, args, options) => {
      const phase = options.env.PHASE ?? "delete";
      events.push(phase);
      if (phase === "prepare") source = args[1];
      return {
        status: phase === checkAt ? status : 0,
        stdout: "PRIVATE",
        stderr: "PRIVATE",
      };
    };
    const launch = verifyLaunch(
      { platform: "darwin", env, dir },
      async () => events.push("launch"),
      assert.fail,
      () => {},
      (root) =>
        prepareKeychain(
          root,
          run,
          () => ({ dev: 1, ino: 2, isFile: () => true }),
          (path, options) => {
            assert.deepEqual(options, { mode: 0o700 });
            events.push(path);
          },
        ),
    );
    if (status === 0) await launch;
    else
      await assert.rejects(launch, {
        message:
          checkAt === "verify"
            ? "Runner keychain fresh process: " + reason
            : "Mac runner keychain: " +
              (reason === "verify_failed" ? "setup failed" : reason),
      });
    assert.ok(source.includes('let file = home + "/' + relativeFile + '"'));
    assert.doesNotMatch(
      source,
      /SecKeychainSet(Default|DomainDefault|SearchList)|SecKeychainUnlock/,
    );
    assert.deepEqual(events, [
      ...["Library", "Library/Preferences", "Library/Keychains"].map((p) =>
        join(home, p),
      ),
      "prepare",
      ...(status !== 0 && checkAt === "prepare"
        ? []
        : ["verify", ...(status === 0 ? ["launch"] : [])]),
    ]);
    draw.saw(status === 0 ? "ready" : "blocked");
  };
  await checkProperty(check, { replay: [0, 0] });
  await checkProperty(check, { replay: [0, 1] });
  const result = await checkProperty(check, {
    everyCase: true,
    maxCases: reasons.length * 2,
  });
  assert.equal(result.cases, reasons.length * 2);
  assert.deepEqual({ ...result.saw }, { ready: 2, blocked: 18 });
});

test("a pre-existing profile directory stops setup before any native call", () => {
  const refused = new Error("already exists");
  for (const at of [1, 2, 3]) {
    let count = 0;
    assert.throws(
      () =>
        prepareKeychain(join(dir, "home"), assert.fail, assert.fail, () => {
          if (++count === at) throw refused;
        }),
      (error) => error === refused,
    );
    assert.equal(count, at);
  }
});

test("a live or unconfirmed child keeps ownership of its keychain until VM disposal", async () => {
  const calls = [];
  const original = new Error("startup");
  const session = { inUse: false };
  await assert.rejects(
    verifyLaunch(
      { platform: "darwin", env, dir, session },
      async (_options, onBlank) => {
        session.inUse = true;
        return watchLaunch(
          {
            child: {
              exitCode: null,
              signalCode: null,
              kill: () => false,
              stdio: [],
            },
            exited: new Promise(() => {}),
            session,
          },
          async () => {
            throw original;
          },
          async () => true,
          onBlank,
        );
      },
      () => assert.fail("unsafe retry"),
      () => {},
      () => ({ state: "temporary", close: () => calls.push("cleanup") }),
    ),
    (e) => e === original,
  );
  assert.deepEqual(calls, []);
  assert.equal(session.inUse, true);
});

test("a throwing fresh process cannot cause keychain deletion or reveal output", () => {
  const events = [];
  const run = (bin, args, config) => {
    const phase = config.env.PHASE ?? "delete";
    events.push(phase);
    if (phase === "verify") throw new Error("PRIVATE");
    return { status: 0 };
  };
  assert.throws(
    () =>
      prepareKeychain(
        join(dir, "home"),
        run,
        () => ({
          dev: 4,
          ino: 2,
          isFile: () => true,
        }),
        () => {},
      ),
    /fresh process/,
  );
  assert.deepEqual(events, ["prepare", "verify"]);
});

test("a native launch survives keychain file replacement without touching the replacement", async () => {
  const session = { inUse: false };
  const events = [];
  let launched = false;
  const value = await verifyLaunch(
    { platform: "darwin", env, dir, session },
    async (_options, onBlank, state) => {
      assert.equal(state, session);
      launched = true;
      state.inUse = true;
      return watchLaunch(
        {
          child: { exitCode: 0, signalCode: null, stdio: [] },
          exited: Promise.resolve(true),
          session: state,
        },
        async () => 123,
        assert.fail,
        onBlank,
      );
    },
    assert.fail,
    () => {},
    (home) =>
      prepareKeychain(
        home,
        (_bin, _args, { env }) => {
          events.push(env.PHASE ?? "delete");
          return { status: 0 };
        },
        () => {
          events.push("stat");
          return { dev: 1, ino: launched ? 2 : 1, isFile: () => true };
        },
        () => {},
      ),
  );
  assert.equal(value, 123);
  assert.deepEqual(events, ["prepare", "stat", "verify"]);
  assert.equal(session.inUse, false);
});

function scratchCases(own) {
  return async (draw) => {
    const mode = draw.pick(["off", "new", "existing", "timeout", "verify", "throw"]);
    const live = draw.pick([true, false]);
    const swap = draw.pick(["unchanged", "replacement", "symlink"]);
    const removed = [];
    let launched = false;
    const start = own(
      "/private/tmp/mj-",
      () => dir,
      (path, options) => removed.push([path, options.recursive]),
      async (path, session) =>
        verifyLaunch(
          {
            platform: "darwin",
            dir: path,
            session,
            env: { ...env, PREPARE_MAC_KEYCHAIN: String(mode !== "off") },
          },
          async () => {
            launched = true;
            session.inUse = live;
            return "native";
          },
          assert.fail,
          () => {},
          (home) => {
            if (mode === "throw") throw new Error("setup stopped");
            return prepareKeychain(
              home,
              (bin, args, { env }) => {
                assert.equal(bin, "/usr/bin/swift");
                if (env.PHASE === "verify")
                  return { status: mode === "verify" ? 1 : 0 };
                return {
                  status: mode === "existing" ? 10 : mode === "timeout" ? null : 0,
                };
              },
              () => ({
                dev: 1,
                ino: launched && swap === "replacement" ? 2 : 1,
                isFile: () => !launched || swap !== "symlink",
              }),
              () => {},
            );
          },
        ),
    );
    const failed = ["timeout", "verify", "throw"].includes(mode);
    if (failed) await assert.rejects(start, /setup|fresh process/);
    else if (live) await assert.rejects(start, /exit unconfirmed/);
    else assert.equal(await start, "native");
    assert.equal(launched, !failed);
    const disposable = mode !== "off";
    assert.deepEqual(removed, !disposable && !live ? [[dir, true]] : []);
    draw.saw(disposable ? "runner" : live ? "in use" : "removed");
  };
}

test("only an ordinary, released scratch directory may be recursively removed", async () => {
  const opts = { everyCase: true, maxCases: 36 };
  const out = await checkProperty(scratchCases(withScratch), opts);
  assert.equal(out.cases, 36);
  assert.deepEqual({ ...out.saw }, { runner: 30, "in use": 3, removed: 3 });
  for (const broken of [
    (prefix, create, remove, run) =>
      withScratch(prefix, create, remove, async (path, session) => {
        try {
          return await run(path, session);
        } finally {
          session.runnerOwnsScratch = false;
        }
      }),
    (prefix, create, remove, run) => withScratch(prefix, create, () => {}, run),
  ]) {
    const fail = await checkProperty(scratchCases(broken), opts).catch((e) => e);
    assert.ok(fail instanceof PropertyFailure);
    const replay = { replay: fail.replay };
    await assert.rejects(checkProperty(scratchCases(broken), replay), PropertyFailure);
    await checkProperty(scratchCases(withScratch), replay);
  }
});
