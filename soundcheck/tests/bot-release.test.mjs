import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  authorizeReleaseMessage,
  matchesReleaseBotToken
} from "../src/lib/bot-release.ts";

const settings = {
  channel: "C123",
  botUser: "U123",
  operators: ["U456"],
  slackToken: "synthetic"
};
const ts = Math.floor(Date.now() / 1000) - 1 + ".000001";

function fixture(text, overrides = {}, item = {}) {
  const claims = new Set();
  return async (method, token, params) => {
    assert.equal(token, settings.slackToken);
    assert.equal(params.get("channel"), settings.channel);
    assert.equal(params.get("timestamp"), ts);
    if (method === "reactions.get")
      return {
        ok: true,
        type: "message",
        channel: settings.channel,
        message: { text, ts, user: "U456", ...overrides },
        ...item
      };
    assert.equal(method, "reactions.add");
    assert.equal(params.get("name"), "ticket");
    if (claims.has(ts)) return { ok: false, error: "already_reacted" };
    claims.add(ts);
    return { ok: true };
  };
}

test("requires the bot bearer credential even when the route is public", () => {
  const token = "ab".repeat(32);
  const hash = createHash("sha256").update(token).digest("hex");
  assert.equal(matchesReleaseBotToken("Bearer " + token, hash), true);
  for (const bad of [null, "synthetic", "Bearer other"])
    assert.equal(matchesReleaseBotToken(bad, hash), false);
  assert.equal(matchesReleaseBotToken("Bearer " + token, undefined), false);
});

for (const [command, action, skip] of [
  ["start release", "start", false],
  ["retry release", "publish", false],
  ["promote mcp", "none", false],
  ["retry release skip verification", "publish", true],
  ["start release skip verification", "start", true]
]) {
  test("maps the verified Slack command: " + command, async () => {
    const slack = fixture("<@U123> " + command);
    const [first, second] = await Promise.all(
      [1, 2].map(() =>
        authorizeReleaseMessage(ts, settings, async (a) => a === action, slack)
      )
    );
    assert.deepEqual(first, {
      user: "U456",
      inputs: {
        action,
        deploy_backend_prod: action !== "none",
        deploy_webapp: action !== "none",
        deploy_mcp_production: action === "none",
        skip_verify: skip
      }
    });
    assert.equal(second.status, 409);
  });
}

test("denies unauthorized, edited, stale, ambiguous and out-of-state requests before claiming", async () => {
  for (const args of [
    ["<@U999> start release"],
    ["please quote <@U123> start release"],
    ["<@U123> promote mcp skip verification"],
    ["<@U123> start release", { edited: {} }],
    ["<@U123> start release", { bot_id: "B1" }],
    ["<@U123> start release", { user: "U000" }],
    ["<@U123> start release", { ts: "wrong" }],
    ["<@U123> start release", {}, { channel: "other" }]
  ]) {
    const mock = fixture(...args);
    const result = await authorizeReleaseMessage(
      ts,
      settings,
      () => assert.fail("unauthorized"),
      mock
    );
    assert.equal(result.status, 403);
  }
  const denied = await authorizeReleaseMessage(
    "1000000000.000001",
    settings,
    () => assert.fail(),
    () => assert.fail()
  );
  assert.equal(denied.status, 403);
  const slack = fixture("<@U123> start release");
  assert.equal(
    (await authorizeReleaseMessage(ts, settings, async () => false, slack))
      .status,
    409
  );
  assert.ok(
    (await authorizeReleaseMessage(ts, settings, async () => true, slack))
      .inputs
  );
});

for (const [request, action] of [
  ["lets start a new release?", "start"],
  ["Let’s kick off the next release, please!", "start"],
  ["could you please retry the failed release?", "publish"],
  ["promote the MCP server to production please", "none"]
]) {
  test("understands a direct Slack request: " + request, async () => {
    const result = await authorizeReleaseMessage(
      ts,
      settings,
      async () => true,
      fixture("<@U123> " + request)
    );
    assert.equal(result.inputs.action, action);
    assert.equal(result.inputs.skip_verify, false);
  });
}

for (const text of [
  "don't start a release",
  "did the release start?",
  "if CI is green, start release",
  "start release tomorrow",
  "start release and then promote MCP",
  "what happens if I say start release?",
  "please start a release without verification with verification"
]) {
  test("does not dispatch: " + text, async () => {
    const response = await authorizeReleaseMessage(
      ts,
      settings,
      () => assert.fail(),
      fixture("<@U123> " + text)
    );
    assert.equal(response.status, 403);
  });
}

test("a free-form request can authorize exactly the proposal its operator approved", async () => {
  const proposalTs = ts.replace(".000001", ".000002");
  const original = fixture("<@U123> ship the next one when you're ready");
  const proposal = {
    ts: proposalTs,
    user: settings.botUser,
    bot_id: "B123",
    thread_ts: ts,
    reactions: [{ name: "white_check_mark", users: ["U456"] }],
    text:
      "React with ✅ to start a new release with verification.\n<https://team.slack.com/archives/" +
      settings.channel +
      "/p" +
      ts.replace(".", "") +
      ">"
  };
  const submit = (overrides = {}, item = {}) =>
    authorizeReleaseMessage(
      ts,
      settings,
      async () => true,
      async (method, token, params) =>
        params.get("timestamp") === proposalTs
          ? {
              ok: true,
              type: "message",
              channel: settings.channel,
              message: { ...proposal, ...overrides },
              ...item
            }
          : original(method, token, params),
      proposalTs
    );
  for (const invalid of [
    { reactions: [] },
    { reactions: [{ name: "white_check_mark", users: ["someone-else"] }] },
    { thread_ts: "wrong" },
    { user: "other" },
    { edited: {} },
    { text: proposal.text.replace(ts.replace(".", ""), "123") },
    { text: proposal.text.replace("start", "do not start") }
  ]) {
    assert.equal((await submit(invalid)).status, 403);
  }
  assert.equal((await submit({}, { channel: "other" })).status, 403);
  assert.deepEqual((await submit()).inputs, {
    action: "start",
    deploy_backend_prod: true,
    deploy_webapp: true,
    deploy_mcp_production: false,
    skip_verify: false
  });
  assert.equal((await submit()).status, 409);
});
