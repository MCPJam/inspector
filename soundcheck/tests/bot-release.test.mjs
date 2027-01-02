import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  authorizeReleaseMessage,
  claimOperatorMessage,
  matchesReleaseBotToken,
  parseBotDispatch
} from "../src/lib/bot-release.ts";

const settings = {
  channel: "C123",
  botUser: "U123",
  operators: ["U456"],
  verifiedOnly: new Map(),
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

const parentTs = Math.floor(Date.now() / 1000) - 60 + ".000002";
const dispatch = (action = "start") => parseBotDispatch({ ts, action });

test("maps each bot action to fixed dashboard inputs", () => {
  for (const [action, workflow] of [
    ["start", "start"],
    ["retry", "publish"],
    ["promote", "none"]
  ]) {
    for (const skipVerification of action === "promote"
      ? [false]
      : [false, true]) {
      assert.deepEqual(parseBotDispatch({ ts, action, skipVerification }), {
        ts,
        inputs: {
          action: workflow,
          deploy_backend_prod: action !== "promote",
          deploy_webapp: action !== "promote",
          deploy_mcp_production: action === "promote",
          skip_verify: skipVerification
        }
      });
    }
    assert.equal(dispatch(action).inputs.skip_verify, false);
  }
});

test("rejects missing or unsupported actions, flags, timestamps and workflow inputs", () => {
  for (const body of [
    null,
    [],
    {},
    { ts },
    { action: "start" },
    { ts: "yesterday", action: "start" },
    { ts, action: "release.yml" },
    { ts, action: "promote", skipVerification: true },
    { ts, action: "retry", skipVerification: "true" },
    { ts, action: "start", ref: "other" }
  ]) {
    assert.equal(parseBotDispatch(body), null);
  }
});

test("accepts the bot's structured choice for an addressed operator message and claims it once", async () => {
  const slack = fixture(
    "The patch is on main now. Let's give it another go, <@U123>."
  );
  const results = await Promise.all(
    ["retry", "start"].map((action) =>
      authorizeReleaseMessage(
        dispatch(action),
        settings,
        async () => true,
        slack
      )
    )
  );
  assert.deepEqual(results[0], {
    user: "U456",
    inputs: dispatch("retry").inputs
  });
  assert.equal(results[1].status, 409);
});

test("rejects unauthorized, edited or stale messages before checking availability or claiming", async () => {
  for (const args of [
    ["just a channel message"],
    ["<@U999> hello"],
    ["<@U123>", { edited: {} }],
    ["<@U123>", { bot_id: "B1" }],
    ["<@U123>", { app_id: "A1" }],
    ["<@U123>", { subtype: "bot_message" }],
    ["<@U123>", { user: "U000" }],
    ["<@U123>", { ts: "wrong" }],
    ["<@U123>", {}, { channel: "other" }],
    ["<@U123>", {}, { ok: false }]
  ]) {
    const result = await authorizeReleaseMessage(
      dispatch(),
      settings,
      () => assert.fail(),
      fixture(...args)
    );
    assert.equal(result.status, 403);
  }
  for (const seconds of [-610, 30]) {
    const messageTs = Math.floor(Date.now() / 1000) + seconds + ".000001";
    const result = await authorizeReleaseMessage(
      parseBotDispatch({ ts: messageTs, action: "retry" }),
      settings,
      () => assert.fail(),
      () => assert.fail()
    );
    assert.equal(result.status, 403);
  }
});

test("an unavailable action leaves the message unclaimed", async () => {
  const slack = fixture("<@U123> Please ship the changes.");
  assert.equal(
    (
      await authorizeReleaseMessage(
        dispatch(),
        settings,
        async () => false,
        slack
      )
    ).status,
    409
  );
  assert.ok(
    (
      await authorizeReleaseMessage(
        dispatch(),
        settings,
        async (action) => action === "start",
        slack
      )
    ).inputs
  );
});

test("a human reply can address Osprey through its thread", async () => {
  const operatorRoot = {
    ts: parentTs,
    user: "U456",
    text: "Can you look at this, <@U123>?"
  };
  const botRoot = { ts: parentTs, user: "U123", bot_id: "B123" };
  async function fromThread(root, parentItem = {}) {
    const reply = fixture("Yes, the staged MCP server.", {
      thread_ts: parentTs
    });
    return authorizeReleaseMessage(
      dispatch("promote"),
      settings,
      async () => true,
      (method, token, params) => {
        if (
          method === "reactions.get" &&
          params.get("timestamp") === parentTs
        ) {
          assert.equal(params.get("channel"), settings.channel);
          return Promise.resolve({
            ok: true,
            type: "message",
            channel: settings.channel,
            message: root,
            ...parentItem
          });
        }
        return reply(method, token, params);
      }
    );
  }
  for (const root of [operatorRoot, botRoot])
    assert.deepEqual(
      (await fromThread(root)).inputs,
      dispatch("promote").inputs
    );
  for (const root of [
    { ...operatorRoot, text: "unrelated" },
    { ...operatorRoot, user: "other" },
    { ...operatorRoot, edited: {} },
    { ...operatorRoot, bot_id: "other" },
    { ...botRoot, user: "other" },
    { ...botRoot, ts: ts },
    undefined
  ])
    assert.equal((await fromThread(root)).status, 403);
  assert.equal((await fromThread(botRoot, { channel: "other" })).status, 403);
});

test("verified-only access requires activation and the configured Slack team", async () => {
  const verifiedOnly = new Map([["U789", "T123"]]);
  for (const [config, team] of [
    [settings, "T123"],
    [{ ...settings, verifiedOnly }, undefined],
    [{ ...settings, verifiedOnly }, "T999"]
  ]) {
    const result = await authorizeReleaseMessage(
      dispatch(),
      config,
      async () => assert.fail("unexpected availability check"),
      fixture("<@U123>", { user: "U789", team })
    );
    assert.equal(result.status, 403);
  }
});

test("verified-only operators can claim exactly the verified actions, even on role overlap", async () => {
  const restricted = new Map([["U789", "T123"]]);
  const run = { workflow: "release", runId: 123, attempt: 1, ts };
  const expectedSha = "a".repeat(40);
  for (const operators of [["U456"], ["U456", "U789"]]) {
    const config = { ...settings, operators, verifiedOnly: restricted };
    for (const [request, allowed] of [
      [dispatch("start"), true],
      [dispatch("retry"), true],
      [dispatch("promote"), false],
      ...["start", "retry"].map((action) => [
        parseBotDispatch({ ts, action, skipVerification: true }),
        false
      ]),
      ...["webapp", "backend"].map((workflow) => [
        { action: "deploy", workflow, expectedSha, ts },
        true
      ]),
      [{ action: "cancel", ...run }, false],
      [{ action: "resume", ...run, expectedSha }, false],
      [{ action: "deploy", workflow: "other", ts }, false],
      [{ action: "future", ts }, false]
    ]) {
      const calls = [];
      const slack = fixture("<@U123>", { user: "U789", team: "T123" });
      const args = [
        config,
        async () => {
          calls.push("available");
          return true;
        },
        async (method, ...rest) => {
          calls.push(method);
          return slack(method, ...rest);
        }
      ];
      const result = request.inputs
        ? await authorizeReleaseMessage(request, ...args)
        : await claimOperatorMessage(request, ...args);
      if (allowed) {
        assert.equal(result.user, "U789");
        assert.deepEqual(calls, ["reactions.get", "available", "reactions.add"]);
      } else {
        assert.equal(result.status, 403);
        assert.deepEqual(calls, ["reactions.get"]);
      }
    }
  }
});
