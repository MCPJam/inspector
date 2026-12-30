import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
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
function fixture(respond) {
  const input = new PassThrough(),
    output = new PassThrough();
  input.on("data", (bytes) => {
    const req = JSON.parse(bytes.toString().slice(0, -1));
    const result = respond(req);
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
  const { probe } = fixture((req) => {
    calls.push(req.method);
    if (req.method === "Target.getTargets")
      return {
        targetInfos: [
          { url: app + "#token=PRIVATE", type: "page", targetId: "a" },
        ],
      };
    if (req.method === "Target.attachToTarget") return { sessionId: "s" };
    assert.equal(req.method, "Runtime.evaluate");
    assert.equal(req.sessionId, "s");
    assert.ok(req.params.expression.includes("location.origin"));
    assert.ok(!req.params.expression.includes("PRIVATE"));
    return { result: { value: calls.length === 3 ? true : "PRIVATE" } };
  });
  assert.equal(await probe.evaluate("true"), true);
  await assert.rejects(
    probe.evaluate("true"),
    /^Error: Invalid desktop response$/,
  );
  assert.deepEqual(calls, [
    "Target.getTargets",
    "Target.attachToTarget",
    "Runtime.evaluate",
    "Runtime.evaluate",
  ]);
  probe.close();
});
test("a broken pipe terminates pending requests without exposing diagnostics", async () => {
  const { probe, output } = fixture(() => null);
  const pending = probe.evaluate("true");
  output.emit("error", new Error("PRIVATE"));
  await assert.rejects(pending, /^Error: Desktop pipe unavailable$/);
  assert.equal(await probe.stage(), "target_list_failed");
  probe.close();
});

test("probe failures identify only the failed boundary, never page or protocol data", async () => {
  const page = { type: "page", url: app + "#PRIVATE", targetId: "PRIVATE" };
  for (const [targetInfos, expected] of [
    [[], "no_page"],
    [[{ ...page, url: "about:blank" }], "no_app_origin"],
    [[{ ...page, url: app + "oauth?PRIVATE" }], "no_allowed_route"],
    [[page, page], "ambiguous_page"],
    [[page], "attach_failed"],
  ]) {
    const calls = [];
    const { probe } = fixture(({ method }) => {
      calls.push(method);
      return method === "Target.getTargets" ? { targetInfos } : {};
    });
    assert.equal(await probe.stage(), expected);
    assert.deepEqual(
      calls,
      expected === "attach_failed"
        ? ["Target.getTargets", "Target.attachToTarget"]
        : ["Target.getTargets"],
    );
    probe.close();
  }
  const { probe, output } = fixture(({ method }) => {
    if (method === "Target.getTargets") return { targetInfos: [page] };
    if (method === "Target.attachToTarget") return { sessionId: "s" };
    output.emit("error", new Error("PRIVATE"));
  });
  assert.equal(await probe.stage(), "evaluation_failed");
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
  const { runInNewContext } = await import("node:vm");
  const location = new URL(app);
  let stage = "app_load/guest_session_failed";
  const window = {};
  const document = {
    querySelector: () => (stage ? { dataset: { stage } } : null),
    getElementById: () => ({ childElementCount: 1 }),
  };
  const { probe } = fixture((req) => {
    if (req.method === "Target.getTargets")
      return {
        targetInfos: [{ url: app, type: "page", targetId: "a" }],
      };
    if (req.method === "Target.attachToTarget") return { sessionId: "s" };
    const value = runInNewContext(req.params.expression, {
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
  assert.equal(await probe.evaluate("true"), true);
  location.pathname = "/oauth";
  assert.equal(await probe.stage(), "invalid_response");
  location.href = "https://other.invalid/tools";
  await assert.rejects(probe.evaluate("true"), /Invalid desktop response/);
  probe.close();
});
