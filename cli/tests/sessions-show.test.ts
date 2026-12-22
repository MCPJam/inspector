import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { runCli } from "./support/cli-run.js";

const messages = ["question", "working", "follow-up", "final answer"].map(
  (text, index) => ({ index, role: index % 2 ? "assistant" : "user", text }),
);
const first = { messages: messages.slice(0, 2), nextMessageIndex: 2 };

async function show(
  t: TestContext,
  pages: readonly object[],
  ...flags: string[]
) {
  const queries: URLSearchParams[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    const page = pages[queries.length];
    queries.push(new URL(url).searchParams);
    assert.ok(page, "unexpected extra request");
    return Response.json({
      projectId: "project",
      messageCount: messages.length,
      ...page,
    });
  });
  const result = await runCli([
    "cloud",
    "sessions",
    "show",
    "--session",
    "fixture",
    "--api-key",
    "sk_test",
    "--api-url",
    "http://127.0.0.1:1/api/v1",
    "--format",
    "json",
    ...flags,
  ]);
  return { ...result, queries };
}

test("sessions show follows short pages through the final assistant reply", async (t) => {
  const result = await show(t, [
    first,
    { messages: messages.slice(2, 3), nextMessageIndex: 3 },
    { messages: messages.slice(3) },
  ]);
  assert.equal(result.exitCode, 0, result.stderr);
  const printed = JSON.parse(result.stdout);
  const session = printed.result ?? printed;
  assert.deepEqual(session.messages, messages);
  assert.equal(session.messages.length, session.messageCount);
  assert.equal(session.nextMessageIndex, undefined);
  assert.deepEqual(
    result.queries.map((q) => q.get("afterMessageIndex")),
    [null, "2", "3"],
  );
  assert.equal(result.queries[1].get("projectId"), "project");
  assert.doesNotMatch(result.stderr, /--after-message/);
});

for (const [flag, value, query] of [
  ["--after-message", "0", "afterMessageIndex"],
  ["--limit", "2", "limit"],
]) {
  test(`sessions show ${flag} keeps one window and hints on stderr`, async (t) => {
    const result = await show(t, [first], flag, value);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.queries.length, 1);
    assert.equal(result.queries[0].get(query), value);
    const printed = JSON.parse(result.stdout);
    const session = printed.result ?? printed;
    assert.deepEqual(session.messages, first.messages);
    assert.equal(session.nextMessageIndex, 2);
    assert.match(result.stderr, /--after-message 2/);
  });
}

test("sessions show leaves a terminal window quiet", async (t) => {
  const result = await show(
    t,
    [{ messages: messages.slice(2) }],
    "--after-message",
    "2",
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /--after-message/);
});

for (const metadata of [
  { messageCount: 0 },
  { messageCount: null, transcriptUnavailable: true },
]) {
  test(`sessions show preserves messageCount ${metadata.messageCount} for a terminal empty page`, async (t) => {
    const result = await show(t, [{ messages: [], ...metadata }]);
    assert.equal(result.exitCode, 0, result.stderr);
    const printed = JSON.parse(result.stdout);
    const session = printed.result ?? printed;
    assert.equal(session.messageCount, metadata.messageCount);
    assert.equal(session.transcriptUnavailable, metadata.transcriptUnavailable);
    assert.deepEqual(session.messages, []);
  });
}

for (const [reason, pages] of [
  ["empty first page", [{ messages: [], nextMessageIndex: 2 }]],
  ["empty continuation", [first, { messages: [] }]],
  [
    "stuck index",
    [first, { messages: messages.slice(2), nextMessageIndex: 2 }],
  ],
  [
    "backward index",
    [first, { messages: messages.slice(2), nextMessageIndex: 1 }],
  ],
] as const) {
  test(`sessions show rejects a broken transcript: ${reason}`, async (t) => {
    const result = await show(t, pages);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.queries.length, pages.length);
    assert.match(result.stderr + result.stdout, /empty page|did not advance/i);
  });
}
