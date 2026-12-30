import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import {
  echoSession,
  exerciseTools,
  rendererStep,
  startEcho,
} from "./released-desktop-tools.mjs";
// The @mcpjam/testing/property source, also available before npm install.
import { checkProperty, PropertyFailure } from "../../testing/src/property.ts";

function dispatch(mutant) {
  return async (draw) => {
    const listed = draw.pick([false, true]);
    const armed = draw.pick([false, true]);
    const tool = draw.pick(["other", "echo"]);
    const value = draw.pick(["other", "matching", "extra"]);
    const repeat = draw.pick([false, true]);
    const f = echoSession();
    f.result("initialize");
    if (listed) f.result("tools/list");
    if (armed) f.arm();
    const params = {
      name: tool,
      arguments: {
        text: value === "other" ? "private" : f.text,
        ...(value === "extra" ? { private: true } : {}),
      },
    };
    const result = f.result("tools/call", params);
    if (repeat) f.result("tools/call", params);
    const match = listed && armed && tool === "echo" && value === "matching";
    assert.equal(!!result, match);
    assert.equal(mutant ? !!result : !!f.receipt(), match && !repeat);
    if (match && !repeat) {
      assert.deepEqual(JSON.parse(result.content[0].text), {
        echo: f.text,
        receipt: f.receipt(),
      });
      assert.notEqual(f.receipt(), f.text);
    }
    draw.saw(!match ? "rejected" : repeat ? "duplicate" : "accepted");
  };
}
test("only one matching call after list and Run can prove dispatch", async () => {
  const options = { everyCase: true, maxCases: 48 };
  const result = await checkProperty(dispatch(false), options);
  assert.equal(result.cases, 48);
  assert.equal(result.skipped, 0);
  assert.deepEqual(
    { ...result.saw },
    { rejected: 46, duplicate: 1, accepted: 1 },
  );
  const failure = await checkProperty(dispatch(true), options).catch((e) => e);
  assert.ok(failure instanceof PropertyFailure);
  await assert.rejects(
    checkProperty(dispatch(true), { replay: failure.replay }),
    PropertyFailure,
  );
  await checkProperty(dispatch(false), { replay: failure.replay });
});

function renderer({
  server = "native-echo",
  packaged = true,
  guest = true,
  path = "/tools",
  runCount = 1,
  result = "",
} = {}) {
  let clicked = 0;
  function node(textContent) {
    return {
      textContent,
      checkVisibility: () => true,
      closest: () => null,
      getAttribute: () => null,
      click: () => clicked++,
    };
  }
  const input = { ...node(""), value: "synthetic" };
  const h2 = {
    ...node("Response"),
    parentElement: { parentElement: { parentElement: { innerText: result } } },
  };
  const elements = {
    'button[title="Refresh tools"]': [node("")],
    "header button": guest ? [node("Create account")] : [],
    'header button[aria-current="true"] span': [node(server)],
    'button[title="Switch tool"] code': [node("echo")],
    'input[placeholder="Enter text"]': [input],
    button: Array.from({ length: runCount }, () => node("Run")),
    h2: [h2],
  };
  const window = { isElectronPackaged: packaged };
  window.top = window;
  const context = {
    window,
    location: { pathname: path },
    document: { querySelectorAll: (s) => elements[s] ?? [] },
  };
  const step = runInNewContext("(" + rendererStep.toString() + ")", context);
  return {
    invoke: (stage) => step(stage, 31001, "synthetic", "fresh"),
    clicks: () => clicked,
  };
}

test("an unrelated server with the same tool cannot be run", () => {
  for (const options of [
    { server: "other" },
    { packaged: false },
    { guest: false },
    { path: "/playground" },
    { runCount: 2 },
  ]) {
    const page = renderer(options);
    assert.equal(page.invoke("run"), false);
    assert.equal(page.clicks(), 0);
  }
  const page = renderer({ path: "/p/test/tools" });
  assert.equal(page.invoke("run"), true);
  assert.equal(page.clicks(), 1);
});

test("requires both the echoed challenge and this call's fresh receipt in Response", () => {
  for (const result of ["", "synthetic", "fresh", "synthetic stale"]) {
    assert.equal(renderer({ result }).invoke("response"), false);
  }
  assert.equal(
    renderer({ result: "synthetic fresh" }).invoke("response"),
    true,
  );
});

test("loopback fixture refuses foreign requests and never reflects malformed input", async (t) => {
  const f = await startEcho();
  t.after(() => f.close());
  const endpoint = "http://127.0.0.1:" + f.port + "/mcp";
  const send = (body, headers = {}) =>
    fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
      redirect: "error",
    });
  for (const [body, headers, status] of [
    ["private", {}, 400],
    ["x".repeat(33000), {}, 413],
    ["private", { origin: "https://other.invalid" }, 404],
    ["private", { authorization: "private" }, 400],
    ["private", { cookie: "private" }, 400],
  ]) {
    const r = await send(body, headers);
    assert.equal(r.status, status);
    assert.equal(await r.text(), "");
  }
  const request = async (method, params) =>
    (
      await send(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }))
    ).json();
  assert.ok((await request("initialize")).result.capabilities.tools);
  assert.equal((await request("tools/list")).result.tools[0].name, "echo");
  f.arm();
  const { result } = await request("tools/call", {
    name: "echo",
    arguments: { text: f.text },
  });
  assert.deepEqual(JSON.parse(result.content[0].text), {
    echo: f.text,
    receipt: f.receipt(),
  });
});

test("a rejected renderer operation exposes only its fixed stage", async () => {
  await assert.rejects(
    exerciseTools({
      async evaluate() {
        throw new Error("private page contents");
      },
    }),
    { message: "Desktop tools probe failed at tools" },
  );
});
