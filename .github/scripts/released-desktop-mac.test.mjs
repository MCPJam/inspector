import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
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
      const enabled = stages.shouldInspectBlankStartup(stage, subscription, {
        exitCode,
        signalCode,
      });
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
