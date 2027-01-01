import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
// Same runner as @mcpjam/testing/property, before npm install.
import { checkProperty, PropertyFailure } from "../../testing/src/property.ts";
import * as stages from "./released-desktop-stages.mjs";

function diagnosticCases(diagnose) {
  return async (draw) => {
    const [status, contentType, expected] = draw.pick([
      [200, "text/html; charset=utf-8", "html"],
      [200, "TEXT/HTML", "html"],
      [200, "text/html-private", "other_type"],
      [200, null, "other_type"],
      [204, "text/html", "other_status"],
      [302, "text/html", "redirect"],
      [403, "private", "client_error"],
      [500, "private", "server_error"],
      [null, null, "unavailable"],
    ]);
    const [exit, keychain] = draw.pick([
      [10, "unlocked"],
      [11, "locked"],
      [12, "missing"],
      [1, "unknown"],
      [null, "unknown"],
    ]);
    const result = await diagnose(
      6543,
      "/private/tmp/sample",
      async (url, options) => {
        assert.equal(url, "http://127.0.0.1:6543/");
        assert.equal(options.method, "HEAD");
        assert.equal(options.redirect, "manual");
        assert.equal(options.credentials, "omit");
        assert.ok(options.signal instanceof AbortSignal);
        if (!status) throw new Error("PRIVATE");
        return {
          status,
          headers: new Headers(
            contentType ? { "content-type": contentType } : {},
          ),
        };
      },
      (bin, args, options) => {
        assert.equal(bin, "/usr/bin/swift");
        assert.deepEqual(options.env, { HOME: "/private/tmp/sample" });
        assert.equal(options.stdio, "ignore");
        assert.ok(options.timeout > 0 && options.timeout <= 30000);
        return { status: exit, stdout: "PRIVATE", stderr: "PRIVATE" };
      },
    );
    assert.deepEqual(result, {
      documentHead: expected,
      defaultKeychain: keychain,
    });
    draw.saw(expected);
    draw.saw(keychain);
  };
}

test("Mac diagnostics keep only the independent document and keychain states", async () => {
  const opts = { everyCase: true, maxCases: 45 };
  const pass = await checkProperty(
    diagnosticCases(stages.macStartupHints),
    opts,
  );
  assert.equal(pass.cases, 45);
  assert.deepEqual(
    { ...pass.saw },
    {
      html: 10,
      other_type: 10,
      other_status: 5,
      redirect: 5,
      client_error: 5,
      server_error: 5,
      unavailable: 5,
      unlocked: 9,
      locked: 9,
      missing: 9,
      unknown: 18,
    },
  );
  for (const mutation of [
    async () => ({ documentHead: "html", defaultKeychain: "unlocked" }),
    async () => ({ documentHead: "PRIVATE", defaultKeychain: "unknown" }),
  ]) {
    const fail = await checkProperty(diagnosticCases(mutation), opts).catch(
      (error) => error,
    );
    assert.ok(fail instanceof PropertyFailure);
    const replay = { replay: fail.replay };
    await assert.rejects(
      checkProperty(diagnosticCases(mutation), replay),
      PropertyFailure,
    );
    await checkProperty(diagnosticCases(stages.macStartupHints), replay);
  }
});

test("the stock document check cannot follow a redirect or disclose its destination", async (t) => {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push([
      req.method,
      req.url,
      req.headers.cookie,
      req.headers.authorization,
    ]);
    res.writeHead(302, { location: "/PRIVATE" }).end();
  });
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const result = await stages.macStartupHints(
    server.address().port,
    "/private/tmp/sample",
    fetch,
    () => ({ status: null }),
  );
  assert.deepEqual(result, {
    documentHead: "redirect",
    defaultKeychain: "unknown",
  });
  assert.deepEqual(seen, [["HEAD", "/", undefined, undefined]]);
});

test("Mac network helper checks are scoped to the live child and return no process data", () => {
  for (const [status, expected] of [
    [0, "present"],
    [1, "absent"],
    [null, "unknown"],
  ]) {
    const child = { pid: 123, exitCode: null, signalCode: null };
    const result = stages.networkHelperAtFailure(
      child,
      (command, args, options) => {
        assert.equal(command, "/usr/bin/pgrep");
        assert.deepEqual(args.slice(0, 3), ["-P", "123", "-f"]);
        assert.ok(
          args[3].includes(
            "--utility-sub-type=network[.]mojom[.]NetworkService",
          ),
        );
        assert.equal(options.stdio, "ignore");
        return { status, stdout: "PRIVATE" };
      },
    );
    assert.equal(result, expected);
    child.exitCode = 1;
    assert.equal(
      stages.networkHelperAtFailure(child, () => assert.fail("exited child")),
      "unknown",
    );
  }
});

test("only a live blank target after healthy but inactive startup requests hints", async () => {
  const result = await checkProperty(
    (draw) => {
      const stage = draw.pick([
        undefined,
        "scope_blank",
        "scope_origin",
        "mounted",
      ]);
      const subscription = draw.pick([
        "never_active",
        "disconnected",
        "no_valid_health_sample",
      ]);
      const [exitCode, signalCode] = draw.pick([
        [null, null],
        [0, null],
        [1, null],
        [null, "SIGTERM"],
      ]);
      const enabled = stages.shouldInspectBlankStartup(
        stage,
        subscription,
        { exitCode, signalCode },
        new stages.RendererSubscriptionTimeout(),
      );
      const expected =
        stage === "scope_blank" &&
        subscription === "never_active" &&
        exitCode === null &&
        signalCode === null;
      assert.equal(enabled, expected);
      draw.saw(enabled ? "enabled" : "disabled");
    },
    { everyCase: true, maxCases: 48 },
  );
  assert.equal(result.cases, 48);
  assert.deepEqual({ ...result.saw }, { enabled: 1, disabled: 47 });
});

const hosted = {
  GITHUB_ACTIONS: "true",
  RUNNER_ENVIRONMENT: "github-hosted",
  GITHUB_REPOSITORY: "MCPJam/inspector",
  GITHUB_REF: "refs/heads/main",
  GITHUB_EVENT_NAME: "workflow_dispatch",
};

function compareCases(verify) {
  // The runner builds these paths even when the case simulates another OS.
  const dir = "/disposable";
  const home = join(dir, "home");
  const comparison = join(dir, "comparison");
  return async (draw) => {
    const platform = draw.pick(["darwin", "win32"]);
    const inspect = draw.pick(["true", "false", undefined]);
    const first = draw.pick(["subscribed", "blank", "failed"]);
    const framework = draw.pick(["43.8.3", "43.8.2", "unreadable"]);
    const second = draw.pick(["subscribed", "failed"]);
    const env = { ...hosted, INSPECT_RENDERER: inspect, HOME: "PRIVATE" };
    const attempts = [];
    const reports = [];
    const error = new Error("original");
    let reads = 0;
    const run = () =>
      verify(
        { platform, env, dir },
        async (options, blank) => {
          attempts.push(options);
          if (attempts.length === 1) {
            if (first === "subscribed") return "real";
            if (first === "blank") blank();
            throw error;
          }
          if (second === "failed") throw new Error("PRIVATE");
          return "PRIVATE";
        },
        () => {
          reads++;
          if (framework === "unreadable") throw new Error("PRIVATE");
          return framework;
        },
        (report) => reports.push(report),
      );
    if (first === "subscribed") assert.equal(await run(), "real");
    else await assert.rejects(run, (observed) => observed === error);
    const eligible =
      platform === "darwin" && inspect === "true" && first === "blank";
    const retry = eligible && framework === "43.8.3";
    assert.equal(reads, Number(eligible));
    assert.equal(attempts.length, retry ? 2 : 1);
    assert.equal(attempts[0].home, home);
    assert.deepEqual(attempts[0].args, [
      `--user-data-dir=${join(home, "profile")}`,
      ...(inspect === "true" ? ["--remote-debugging-pipe"] : []),
    ]);
    if (retry) {
      assert.equal(attempts[1].home, comparison);
      assert.deepEqual(attempts[1].args, [
        `--user-data-dir=${join(comparison, "profile")}`,
        "--remote-debugging-pipe",
        "--use-mock-keychain",
      ]);
      assert.equal(attempts[1].comparison, true);
      assert.deepEqual(attempts[1].stdio, attempts[0].stdio);
    }
    const result = retry
      ? second === "subscribed"
        ? "subscribed"
        : "not_confirmed"
      : "unsupported";
    assert.deepEqual(
      reports,
      eligible ? [{ event: "mac_mock_keychain_comparison", result }] : [],
    );
    draw.saw(eligible ? result : "skipped");
  };
}

test("only an opted-in blank Mac failure gets one isolated comparison and still fails", async () => {
  const { verifyLaunch } = await import("./released-desktop.mjs");
  const opts = { everyCase: true, maxCases: 108 };
  const pass = await checkProperty(compareCases(verifyLaunch), opts);
  assert.equal(pass.cases, 108);
  assert.deepEqual(
    { ...pass.saw },
    {
      subscribed: 1,
      not_confirmed: 1,
      unsupported: 4,
      skipped: 102,
    },
  );
  for (const broken of [
    (config, launch, version, report) =>
      verifyLaunch({ ...config, platform: "win32" }, launch, version, report),
    (config, launch, version, report) =>
      verifyLaunch(config, launch, version, report).catch(() => "real"),
    (config, launch, version, report) =>
      verifyLaunch(
        config,
        (options, blank) => {
          if (options.comparison) {
            options.args[0] = `--user-data-dir=${join(config.dir, "home", "profile")}`;
          }
          return launch(options, blank);
        },
        version,
        report,
      ),
  ]) {
    const fail = await checkProperty(compareCases(broken), opts).catch(
      (error) => error,
    );
    assert.ok(fail instanceof PropertyFailure);
    const replay = { replay: fail.replay };
    await assert.rejects(
      checkProperty(compareCases(broken), replay),
      PropertyFailure,
    );
    await checkProperty(compareCases(verifyLaunch), replay);
  }
});

test("a non-hosted comparison request cannot launch a process", async () => {
  const { verifyLaunch } = await import("./released-desktop.mjs");
  const env = {
    ...hosted,
    INSPECT_RENDERER: "true",
    RUNNER_ENVIRONMENT: "self-hosted",
  };
  await assert.rejects(
    verifyLaunch({ platform: "darwin", env, dir: "/disposable" }, () =>
      assert.fail(),
    ),
    /disposable hosted workflow/,
  );
});

test("a failing comparison reporter cannot replace the original startup error", async () => {
  const { verifyLaunch } = await import("./released-desktop.mjs");
  const env = { ...hosted, INSPECT_RENDERER: "true" };
  for (const report of [
    () => {
      throw new Error("private write error");
    },
    async () => {
      throw new Error("private rejection");
    },
  ]) {
    const original = new Error("startup");
    await assert.rejects(
      verifyLaunch(
        { platform: "darwin", env, dir: "/disposable" },
        async ({ comparison }, blank) => {
          if (comparison) return;
          blank();
          throw original;
        },
        () => "43.8.3",
        report,
      ),
      (error) => error === original,
    );
  }
});

test("a comparison requires successful diagnostics and complete teardown", async () => {
  const { watchLaunch } = await import("./released-desktop.mjs");
  const pass = await checkProperty(
    async (draw) => {
      const teardown = draw.pick([
        "kill",
        "refused",
        "exit",
        "unconfirmed",
        "destroy",
        "clean",
      ]);
      const status = draw.pick(["success", "blank", "report_failed", "other"]);
      const original = new Error("startup");
      const cleanupError = new Error("teardown");
      const events = [];
      function step(name) {
        events.push(name);
        if (name === teardown) throw cleanupError;
      }
      const child = {
        exitCode: null,
        signalCode: null,
        kill: () => {
          step("kill");
          return teardown !== "refused";
        },
        stdio: [null, null, null, null, { destroy: () => step("destroy") }],
      };
      const run = () =>
        watchLaunch(
          {
            child,
            exited: {
              then(resolve) {
                step("exit");
                resolve(teardown !== "unconfirmed");
              },
            },
          },
          async () => {
            if (status === "success") return "timings";
            throw original;
          },
          async () => {
            if (status === "report_failed") throw new Error("PRIVATE");
            return status === "blank";
          },
          () => events.push("compare"),
        );
      if (status === "success" && teardown === "clean") {
        assert.equal(await run(), "timings");
      } else {
        await assert.rejects(run, (error) => {
          if (status !== "success") return error === original;
          if (teardown === "refused")
            return error.message === "Desktop termination failed";
          if (teardown === "unconfirmed")
            return error.message === "Desktop exit unconfirmed";
          return error === cleanupError;
        });
      }
      const compare = status === "blank" && teardown === "clean";
      if (compare)
        assert.deepEqual(events, ["kill", "exit", "destroy", "compare"]);
      else assert.ok(!events.includes("compare"));
      assert.ok(events.includes("destroy"));
      draw.saw(compare ? "compare" : "skip");
    },
    { everyCase: true, maxCases: 24 },
  );
  assert.equal(pass.cases, 24);
  assert.deepEqual({ ...pass.saw }, { compare: 1, skip: 23 });
});
