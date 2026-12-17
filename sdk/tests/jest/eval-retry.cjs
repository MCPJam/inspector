// Build the SDK first. Run with Node's test runner, or with Jest in Node mode:
// NODE_OPTIONS=--experimental-vm-modules jest --testRegex 'eval-retry\.cjs$' --runInBand
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { createServer } = require("node:http");
const { setTimeout: delay } = require("node:timers/promises");

const test = globalThis.test
  ? (name, run) => globalThis.test(name, run, 20_000)
  : (name, run) => require("node:test").test(name, { timeout: 20_000 }, run);
const sdk = () => import(process.env.EVAL_RETRY_SDK_ENTRY ?? "../../dist/index.js");
const reference = process.env.EVAL_RETRY_PUBLISHED === "1";

async function listen(handle) {
  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      response.destroy(error);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: "http://127.0.0.1:" + server.address().port,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function read(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function exercise(fault, suiteCount = 1) {
  const { EvalSuite, EvalTest } = await sdk();
  const receipts = new Map();
  const attempts = new Map();
  const starts = new Set();
  const pendingRequests = [];
  let callbacks = 0;
  let dropped = 0;
  const upstream = await listen(async (request, response) => {
    const body = JSON.parse(await read(request));
    response.setHeader("content-type", "application/json");
    if (request.url.endsWith("start-run")) {
      starts.add(body.runStartId);
      response.end(JSON.stringify({
        ok: true, runStartId: body.runStartId, projectId: "project", organizationId: "org",
      }));
      return;
    }
    if (!receipts.has(body.iterationKey)) {
      receipts.set(body.iterationKey, {
        ok: true, ...body, paymentId: "payment-" + receipts.size,
      });
    }
    response.end(JSON.stringify(receipts.get(body.iterationKey)));
  });
  const proxy = await listen(async (request, response) => {
    const route = request.url;
    const bytes = await read(request);
    let first = false;
    if (route.endsWith("pay-iteration")) {
      const { iterationKey } = JSON.parse(bytes);
      const history = attempts.get(iterationKey) ?? [];
      first = history.length === 0;
      history.push({ bytes, at: Date.now() });
      attempts.set(iterationKey, history);
    }
    if (first && fault === "timeout") return;
    if (first && fault === "reset") {
      request.socket.destroy();
      return;
    }
    if (first && fault === "server") {
      response.writeHead(500).end("{}");
      return;
    }
    if (first && fault === "rate-limit") {
      response.writeHead(429, { "retry-after": "0.15" });
      response.end(JSON.stringify({ code: "RATE_LIMITED" }));
      return;
    }
    const accepted = await fetch(upstream.url + route, { method: "POST", body: bytes });
    const reply = await accepted.arrayBuffer();
    if (first && fault === "lost-payment" && accepted.ok) {
      dropped++;
      request.socket.destroy();
      return;
    }
    if (first && fault === "stream" && accepted.ok) {
      response.writeHead(200, { "content-type": "application/json" });
      response.write("{");
      await delay(20);
      response.destroy();
      return;
    }
    response.writeHead(accepted.status, { "content-type": "application/json" });
    response.end(Buffer.from(reply));
  });
  try {
    for (let number = 0; number < suiteCount; number++) {
      const executor = {
        run() { throw new Error("The callback needs no model"); },
        withOptions: () => executor,
        getPromptHistory: () => [],
        resetPromptHistory() {},
      };
      const suite = new EvalSuite({ name: "retry-" + number });
      suite.add(new EvalTest({
        id: "case", name: "case", execute: async () => { callbacks++; },
      }));
      pendingRequests.push(suite.run(executor, {
        iterations: 1,
        apiKey: "sk_test",
        mcpjam: { enabled: false, baseUrl: proxy.url, project: "project" },
      }));
    }
    const outcomes = await Promise.allSettled(pendingRequests);
    assert.equal(starts.size, suiteCount);
    assert.equal(attempts.size, suiteCount);
    assert.equal(receipts.size, suiteCount);
    if (fault === "lost-payment") assert.equal(dropped, suiteCount);
    for (const [key, history] of attempts) {
      if (reference) {
        assert.equal(history.length, 1);
        continue;
      }
      assert.equal(history.length, 2);
      assert.ok(history[1].bytes.equals(history[0].bytes));
      if (fault === "rate-limit") assert.ok(history[1].at - history[0].at >= 150);
      assert.ok(receipts.has(key));
    }
    assert.equal(callbacks, reference ? 0 : suiteCount);
    for (const outcome of outcomes) {
      if (reference) {
        assert.equal(outcome.status, "rejected");
        assert.equal(outcome.reason.code, "PLATFORM_FEE_UNAVAILABLE");
      } else {
        assert.equal(outcome.status, "fulfilled", outcome.reason?.message);
        assert.equal(outcome.value.aggregate.iterations, 1);
        assert.equal(outcome.value.aggregate.successes, 1);
      }
    }
  } finally {
    await proxy.close();
    await upstream.close();
  }
}

const faults = ["timeout", "reset", "server", "rate-limit", "lost-payment", "stream"];
for (const fault of reference ? ["lost-payment"] : faults) {
  test(fault, async () => exercise(fault));
}
if (!reference) {
  test("31 simultaneous lost payments keep one callback and receipt per suite",
    async () => exercise("lost-payment", 31));
}
