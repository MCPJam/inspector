import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchAsset } from "../check-local-harness-release.mjs";

const base = "https://example.org/packs/";
const name = "pack.tar.gz";

test("restarts interrupted downloads from the same pinned URL", async (t) => {
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("complete"),
  );
  fetch.mock.mockImplementationOnce(async () => {
    throw new TypeError("fetch failed");
  });
  fetch.mock.mockImplementationOnce(async () => {
    const response = new Response("partial");
    response.arrayBuffer = async () => {
      throw new TypeError("terminated");
    };
    return response;
  }, 1);
  const wait = t.mock.fn();
  assert.deepEqual(await fetchAsset(base, name, wait), Buffer.from("complete"));
  assert.deepEqual(
    wait.mock.calls.map((c) => c.arguments[0]),
    [1000, 2000],
  );
  for (const call of fetch.mock.calls) {
    assert.equal(call.arguments[0].href, base + name);
  }
});

test("persistent transport errors block after three attempts", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("fetch failed");
  });
  await assert.rejects(
    fetchAsset(base, name, t.mock.fn()),
    /pack.tar.gz: fetch failed/,
  );
  assert.equal(fetch.mock.callCount(), 3);
});

test("missing assets still block immediately", async (t) => {
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 404 }),
  );
  await assert.rejects(fetchAsset(base, name, t.mock.fn()), /responded 404/);
  assert.equal(fetch.mock.callCount(), 1);
});
