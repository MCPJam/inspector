import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { checkProperty, PropertyFailure } from "../../testing/src/property.ts";
import { openDesktopPipe, selectPage } from "./released-desktop-pipe.mjs";
const app = "http://127.0.0.1:6543/";
function pageCases(select) {
  return (draw) => {
    const [url, local] = draw.pick([
      [app, true],
      [app + "#token=PRIVATE", true],
      [app + "oauth", false],
      ["http://127.0.0.1:6544/", false],
      ["https://example.invalid/", false],
      ["http://127.0.0.1:6543@external.invalid/", false],
    ]);
    const type = draw.pick(["page", "iframe"]);
    const repeat = draw.pick([1, 2]);
    const ok = local && type === "page" && repeat === 1;
    draw.saw(ok ? "chosen" : "ignored");
    assert.equal(
      select(
        Array.from({ length: repeat }, () => ({ targetId: "id", type, url })),
        6543,
      ),
      ok ? "id" : undefined,
    );
  };
}
test("attach only to the single packaged Inspector page on the reserved port", async () => {
  const opts = { everyCase: true, maxCases: 24 };
  const result = await checkProperty(pageCases(selectPage), opts);
  assert.equal(result.cases, 24);
  assert.deepEqual({ ...result.saw }, { chosen: 2, ignored: 22 });
  for (const mutation of [() => undefined, () => "id"]) {
    const fail = await checkProperty(pageCases(mutation), opts).catch((e) => e);
    assert.ok(fail instanceof PropertyFailure);
    await assert.rejects(
      checkProperty(pageCases(mutation), { replay: fail.replay }),
      PropertyFailure,
    );
    await checkProperty(pageCases(selectPage), { replay: fail.replay });
  }
});
const prepared = { result: { type: "function", objectId: "step" } };

function runGuard(params, context, step) {
  assert.equal(params.objectId, "step");
  assert.equal(params.awaitPromise, true);
  assert.equal(params.returnByValue, true);
  const guard = runInNewContext(
    "(" + params.functionDeclaration + ")",
    context,
  );
  return guard.call(step, ...params.arguments.map(({ value }) => value));
}

function fixture(respond) {
  const input = new PassThrough(),
    output = new PassThrough();
  input.on("data", async (bytes) => {
    const req = JSON.parse(bytes.toString().slice(0, -1));
    const result = await respond(req);
    if (!result) return;
    const reply = Buffer.from(
      JSON.stringify({ id: req.id, sessionId: req.sessionId, result }) + "\0",
    );
    output.write(reply.subarray(0, 4));
    output.write(reply.subarray(4));
  });
  return {
    probe: openDesktopPipe({ stdio: [, , , input, output] }, 6543),
    output,
  };
}
test("only a boolean can escape the scoped expression and the page is rechecked on every action", async () => {
  const calls = [];
  const { probe } = fixture(async (req) => {
    calls.push(req.method);
    if (req.method === "Target.getTargets")
      return {
        targetInfos: [
          { url: app + "#token=PRIVATE", type: "page", targetId: "a" },
        ],
      };
    if (req.method === "Target.attachToTarget") return { sessionId: "s" };
    if (req.method === "Runtime.evaluate") return prepared;
    assert.equal(req.method, "Runtime.callFunctionOn");
    assert.equal(req.sessionId, "s");
    assert.ok(req.params.functionDeclaration.includes("location.origin"));
    assert.ok(!req.params.functionDeclaration.includes("PRIVATE"));
    return { result: { value: calls.length === 4 ? true : "PRIVATE" } };
  });
  assert.equal(await probe.evaluate("root"), true);
  await assert.rejects(
    probe.evaluate("root"),
    /^Error: Invalid desktop response$/,
  );
  assert.deepEqual(calls, [
    "Target.getTargets",
    "Target.attachToTarget",
    "Runtime.evaluate",
    "Runtime.callFunctionOn",
    "Runtime.callFunctionOn",
  ]);
  probe.close();
});
test("a broken pipe terminates pending requests without exposing diagnostics", async () => {
  const { probe, output } = fixture(() => null);
  const pending = probe.evaluate("root");
  output.emit("error", new Error("PRIVATE"));
  await assert.rejects(pending, /^Error: Desktop pipe unavailable$/);
  assert.equal(await probe.stage(), "targets_closed");
  probe.close();
});

test("private descriptors are opt-in, with no debug listener on either platform", async () => {
  const { launchOptions } = await import("./released-desktop.mjs");
  for (const mac of [true, false]) {
    const normal = launchOptions("fixture", mac, false);
    const diagnostics = launchOptions("fixture", mac, true);
    assert.deepEqual(normal.args, ["--user-data-dir=fixture"]);
    assert.equal(normal.stdio.length, 3);
    assert.deepEqual(diagnostics.args, [
      ...normal.args,
      "--remote-debugging-pipe",
    ]);
    assert.deepEqual(diagnostics.stdio, [...normal.stdio, "pipe", "pipe"]);
  }
});

test("startup diagnostic reports bounded stages and never follows a redirect", async () => {
  const location = new URL(app);
  let stage = "app_load/guest_session_failed";
  const window = {};
  const document = {
    querySelector: () => (stage ? { dataset: { stage } } : null),
    getElementById: () => ({ childElementCount: 1 }),
  };
  const { probe } = fixture(async (req) => {
    if (req.method === "Target.getTargets")
      return {
        targetInfos: [{ url: app, type: "page", targetId: "a" }],
      };
    if (req.method === "Target.attachToTarget") return { sessionId: "s" };
    if (req.method === "Runtime.evaluate") return prepared;
    const value = await runGuard(req.params, {
      URL,
      window,
      top: window,
      location,
      document,
    });
    return { result: { value } };
  });
  assert.equal(await probe.stage(), stage);
  stage = "PRIVATE";
  assert.equal(await probe.stage(), "unknown_card");
  stage = null;
  assert.equal(await probe.stage(), "mounted");
  location.pathname = "/p/abc/tools";
  assert.equal(await probe.evaluate("root"), true);
  location.pathname = "/oauth";
  assert.equal(await probe.stage(), "scope_path");
  location.href = "https://other.invalid/tools";
  await assert.rejects(probe.evaluate("root"), /Invalid desktop response/);
  probe.close();
});

test("only fixed diagnostic outcomes escape a private channel", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const steps = ["targets", "attach", "prepare", "evaluate"];
  const result = await checkProperty(
    async (draw) => {
      const step = draw.pick(steps);
      const reason = draw.pick(["timeout", "rejected", "closed", "invalid"]);
      const input = new PassThrough(),
        output = new PassThrough();
      const probe = openDesktopPipe({ stdio: [, , , input, output] }, 6543);
      let calls = 0;
      input.on("data", (bytes) => {
        calls++;
        const req = JSON.parse(bytes.toString().slice(0, -1));
        const reply = (body) =>
          output.write(
            JSON.stringify({
              id: req.id,
              sessionId: req.sessionId,
              ...body,
            }) + "\0",
          );
        if (steps[req.id - 1] === step) {
          if (reason === "timeout") return t.mock.timers.tick(2501);
          if (reason === "closed")
            return output.emit("error", new Error("PRIVATE"));
          if (reason === "invalid") return output.write("PRIVATE\0");
          return reply({ error: { message: "PRIVATE" } });
        }
        reply({
          result:
            req.id === 1
              ? {
                  targetInfos: [
                    {
                      url: app + "#token=PRIVATE",
                      type: "page",
                      targetId: "PRIVATE",
                    },
                  ],
                }
              : req.id === 2
                ? { sessionId: "PRIVATE" }
                : prepared,
        });
      });
      assert.equal(await probe.stage(), step + "_" + reason);
      assert.equal(await probe.stage(), step + "_" + reason);
      await assert.rejects(probe.evaluate("root"));
      assert.equal(calls, steps.indexOf(step) + 1);
      draw.saw(reason);
      probe.close();
    },
    { everyCase: true, maxCases: 16 },
  );
  assert.equal(result.cases, 16);
  assert.deepEqual(
    { ...result.saw },
    { timeout: 4, closed: 4, invalid: 4, rejected: 4 },
  );
});

test("unavailable and disallowed pages are distinct and never attached", async () => {
  const local = { url: app + "#token=PRIVATE", type: "page", targetId: "a" };
  for (const [targetInfos, expected] of [
    [[], "page_absent"],
    [[{ ...local, url: "https://private.invalid/" }], "page_blocked"],
    [[local, local], "page_ambiguous"],
    [["PRIVATE"], "targets_invalid"],
  ]) {
    const { probe } = fixture(async (req) => {
      assert.equal(req.method, "Target.getTargets");
      return { targetInfos };
    });
    assert.equal(await probe.stage(), expected);
    probe.close();
  }
});

test("only inspected macOS builds use short private scratch paths", async () => {
  const { scratchPrefix } = await import("./released-desktop.mjs");
  for (const mac of [false, true]) {
    for (const diagnose of [false, true]) {
      const prefix = scratchPrefix(mac, diagnose, "ordinary");
      if (mac && diagnose) assert.equal(prefix, "/private/tmp/mj-");
      else assert.ok(prefix.startsWith("ordinary"));
    }
  }
});

test("synchronous write errors never reach workflow output", async () => {
  const input = new PassThrough(),
    output = new PassThrough();
  input.write = () => {
    throw new Error("PRIVATE");
  };
  const probe = openDesktopPipe({ stdio: [, , , input, output] }, 6543);
  assert.equal(await probe.stage(), "targets_closed");
  await assert.rejects(
    probe.evaluate("root"),
    /^Error: Desktop pipe unavailable$/,
  );
});

test("the workflow snapshot preserves a tool probe rejection even if a new page would be mounted", async () => {
  const { exerciseTools } = await import("./released-desktop-tools.mjs");
  const input = new PassThrough(),
    output = new PassThrough();
  const probe = openDesktopPipe({ stdio: [, , , input, output] }, 6543);
  const calls = [];
  input.on("data", (bytes) => {
    const { id, sessionId, method, params } = JSON.parse(
      bytes.toString().slice(0, -1),
    );
    calls.push(method);
    const reply = (body) =>
      output.write(JSON.stringify({ id, sessionId, ...body }) + "\0");
    if (calls.length === 1) return reply({ error: { message: "PRIVATE" } });
    if (method === "Target.getTargets")
      return reply({
        result: { targetInfos: [{ type: "page", url: app, targetId: "new" }] },
      });
    if (method === "Target.attachToTarget")
      return reply({ result: { sessionId: "new" } });
    if (method === "Runtime.evaluate") return reply({ result: prepared });
    return reply({
      result: {
        result: { value: params.arguments[2].value === "root" },
      },
    });
  });
  await assert.rejects(exerciseTools(probe), {
    message: "Desktop tools probe failed at tools",
  });
  assert.equal(await probe.stage(), "targets_rejected");
  await assert.rejects(
    probe.evaluate("root"),
    /^Error: Desktop pipe unavailable$/,
  );
  assert.deepEqual(calls, ["Target.getTargets"]);
  probe.close();
});

test("a selected page can change before evaluation without disclosing the destination", async () => {
  const result = await checkProperty(
    async (draw) => {
      const [url, expected, origin] = draw.pick([
        [app, "allowed"],
        [app + "p/test/tools", "allowed"],
        ["about:blank", "scope_blank"],
        ["chrome-error://chromewebdata/", "scope_error_document"],
        ["data:text/plain,PRIVATE", "scope_opaque"],
        [app, "scope_opaque", "null"],
        ["https://other.invalid/tools", "scope_origin"],
        ["http://127.0.0.1:6555/", "scope_origin"],
        ["http://user:PRIVATE@127.0.0.1:6543/", "scope_credentials"],
        [app + "oauth", "scope_path"],
      ]);
      const framed = draw.pick([false, true]);
      const code = framed ? "scope_frame" : expected;
      const calls = [];
      let actions = 0;
      let wire;
      const window = { origin };
      const { probe } = fixture(async (req) => {
        calls.push(req.method);
        if (req.method === "Target.getTargets")
          return {
            targetInfos: [
              { type: "page", targetId: "id", url: app + "#PRIVATE" },
            ],
          };
        if (req.method === "Target.attachToTarget") return { sessionId: "s" };
        if (req.method === "Runtime.evaluate") return prepared;
        const value = await runGuard(
          req.params,
          {
            URL,
            window,
            top: framed ? {} : window,
            location: new URL(url + "#PRIVATE"),
          },
          () => {
            actions++;
            return true;
          },
        );
        wire = value;
        return { result: { value } };
      });
      if (code === "allowed") {
        assert.equal(await probe.evaluate("tools"), true);
        assert.equal(actions, 1);
      } else {
        await assert.rejects(
          probe.evaluate("tools"),
          /^Error: Invalid desktop response$/,
        );
        assert.equal(await probe.stage(), code);
        assert.equal(actions, 0);
      }
      assert.deepEqual(calls, [
        "Target.getTargets",
        "Target.attachToTarget",
        "Runtime.evaluate",
        "Runtime.callFunctionOn",
      ]);
      assert.ok(typeof wire === "boolean" || Number.isInteger(wire));
      draw.saw(code);
      probe.close();
    },
    { everyCase: true, maxCases: 20 },
  );
  assert.equal(result.cases, 20);
  assert.deepEqual(
    { ...result.saw },
    {
      allowed: 2,
      scope_frame: 10,
      scope_blank: 1,
      scope_error_document: 1,
      scope_opaque: 2,
      scope_origin: 2,
      scope_credentials: 1,
      scope_path: 1,
    },
  );
});

test("unexpected null is not evidence of a navigation", async () => {
  const { probe } = fixture(async (req) => {
    if (req.method === "Target.getTargets")
      return { targetInfos: [{ type: "page", targetId: "a", url: app }] };
    if (req.method === "Target.attachToTarget") return { sessionId: "s" };
    if (req.method === "Runtime.evaluate") return prepared;
    return { result: { value: null } };
  });
  assert.equal(await probe.stage(), "evaluate_invalid");
  probe.close();
});

test("async tool results cross the guard only as booleans and inputs stay out of code", async () => {
  for (const result of [true, false, 1, "PRIVATE"]) {
    const window = {};
    const context = { URL, window, top: window, location: new URL(app) };
    const args = ["response", 6544, "PRIVATE');throw 1;//", "receipt"];
    let action;
    let wire;
    const { probe } = fixture(async (req) => {
      if (req.method === "Target.getTargets")
        return { targetInfos: [{ type: "page", targetId: "a", url: app }] };
      if (req.method === "Target.attachToTarget") return { sessionId: "s" };
      if (req.method === "Runtime.evaluate") {
        assert.ok(!req.params.expression.includes("PRIVATE"));
        action = runInNewContext(req.params.expression, context);
        return prepared;
      }
      assert.equal(req.method, "Runtime.callFunctionOn");
      assert.ok(!req.params.functionDeclaration.includes("PRIVATE"));
      wire = await runGuard(req.params, context, async (...received) => {
        assert.deepEqual(received, args);
        assert.equal(action(...received), false);
        return result;
      });
      return { result: { value: wire } };
    });
    const pending = probe.evaluate("tools", ...args);
    if (typeof result === "boolean") assert.equal(await pending, result);
    else {
      await assert.rejects(pending, /Invalid desktop response/);
      assert.equal(await probe.stage(), "evaluate_invalid");
    }
    assert.equal(wire, typeof result === "boolean" ? result : null);
    probe.close();
  }
});
