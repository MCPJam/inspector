import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";
import "./release-bot-upstreams.mjs";
import { reruns } from "./recovery-upstreams.mjs";

// Exercise the real POST route with a synthetic, independently reviewed
// publisher combination. No runtime setting can enable these fixture IDs.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (
      specifier.startsWith("@/lib/") ||
      (specifier.startsWith("./") && context.parentURL?.includes("/src/lib/"))
    ) {
      const name = specifier.split("/").at(-1);
      if (name === "release-card-data" || name === "perform-release-dispatch") {
        const stub =
          name === "release-card-data"
            ? "export function readReleaseCard(){return {}}"
            : "export function performReleaseDispatch(){throw Error()}";
        return {
          shortCircuit: true,
          url: "data:text/javascript," + encodeURIComponent(stub)
        };
      }
      return {
        shortCircuit: true,
        url: new URL("../src/lib/" + name + ".ts", import.meta.url).href
      };
    }
    return next(specifier, context);
  }
});
const { reviewedPublishers } =
  await import("../src/lib/reviewed-publishers.ts");
reviewedPublishers.push(["1".repeat(40), "2".repeat(40), "3".repeat(40)]);
const { GET, POST } = await import("../src/app/api/release/bot/route.ts");
hooks.deregister();
const botToken = "ab".repeat(32);
Object.assign(process.env, {
  GITHUB_PAT: "synthetic-dispatch-token",
  RELEASE_BOT_TOKEN_SHA256: createHash("sha256").update(botToken).digest("hex"),
  RELEASE_BOT_SLACK_CHANNEL: "fixture-channel",
  RELEASE_BOT_SLACK_USER: "fixture-bot",
  RELEASE_BOT_SLACK_OPERATORS: "fixture-operator",
  RELEASE_BOT_SLACK_VERIFIER_TOKEN: "fixture-verifier"
});
test("resume requires exact operator intent and rechecks before failed jobs only", async () => {
  const response = await GET(
    new Request(
      "https://example.invalid/api/release/bot?action=blockers&workflow=release&runId=501&threadTimestamp=1700000000.000123",
      { headers: { authorization: "Bearer " + botToken } }
    )
  );
  const { recovery, run } = await response.json();
  assert.equal(run.canRerun, false);
  assert.equal(recovery.eligible, true);
  assert.match(
    recovery.proposal,
    /Resume failed jobs for Inspector release 501/
  );
  const submit = async (scenario, overrides = {}) => {
    const response = await POST(
      new Request("https://example.invalid/api/release/bot", {
        method: "POST",
        headers: {
          authorization: "Bearer " + botToken,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          confirmedReply:
            scenario === 2 ? "Retry the failed release" : "Go ahead",
          action: "resume",
          workflow: "release",
          runId: 501,
          attempt: 1,
          proposalTimestamp: seconds + ".7" + String(scenario).padStart(5, "0"),
          expectedSha: "a".repeat(40),
          ts: seconds + ".8" + String(scenario).padStart(5, "0"),
          ...overrides
        })
      })
    );
    return response.status;
  };
  const seconds = Math.floor(Date.now() / 1000) - 5;
  assert.equal(await submit(4, { skipVerification: true }), 400);
  assert.equal(await submit(4, { ts: "1000000000.000000" }), 403);
  assert.equal(await submit(4, { workflow: "backend" }), 400);
  assert.equal(await submit(4, { expectedSha: "main" }), 400);
  assert.equal(await submit(4, { ts: undefined }), 400);
  assert.equal(await submit(1), 409, "backend dispatch outcome unknown");
  assert.equal(await submit(2), 200, "setup failed before backend dispatch");
  assert.deepEqual(
    reruns,
    [2],
    "only failed jobs requested; passing builds preserved"
  );
  assert.equal(await submit(2), 409, "duplicate message");
  assert.equal(await submit(3), 409, "green parent with red staging browser");
  assert.equal(
    await submit(4),
    200,
    "dependencies visible before bulk publish"
  );
  assert.equal(await submit(6), 409, "registry unavailable");
  assert.equal(await submit(7), 409, "missing ready");
  assert.equal(await submit(8), 409, "bulk publish already ran");
  assert.equal(await submit(9), 409, "attempt changed");
  assert.equal(await submit(10), 403, "unauthorized sender");
  assert.equal(await submit(11), 403, "proposal bound to a different commit");
  assert.equal(await submit(12), 503, "lost receipt");
  assert.equal(await submit(12), 409, "claim survives timeout");
  assert.equal(await submit(13), 409, "main moved");
  assert.equal(await submit(14), 409, "new competing deploy after claim");
  assert.equal(await submit(15), 409, "backend tests red");
  assert.equal(await submit(16), 409, "exact endpoint ahead of packument");
  assert.equal(await submit(17), 409, "release tag exists");
  assert.equal(
    await submit(18),
    409,
    "both npm reads stale after partial publication"
  );
  assert.equal(await submit(19), 409, "stale npm 404 after claim");
  assert.equal(await submit(20), 403, "second proposal intervened");
  assert.equal(await submit(21), 403, "superseded reply");
  assert.equal(await submit(22), 403, "other incident thread");
  assert.equal(await submit(23), 403, "unrelated acknowledgement");
  assert.equal(await submit(24), 409, "old publisher could repeat a write");
  assert.equal(await submit(25), 409, "bulk versions unchanged despite 404");
  assert.equal(await submit(26), 409, "gap in publication history");
  assert.equal(
    await submit(28),
    403,
    "unrelated acknowledgement is not the interpreted reply"
  );
  assert.equal(await submit(29), 503, "incomplete job page");
  assert.deepEqual(
    reruns,
    [2, 4, 12],
    "no duplicate dispatch, including after lost receipt"
  );
  assert.equal(await submit(27), 409, "newer failed run after approval");
});
