import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { flagFromEvent, isSecurityFlag, main, recordFlag } from "./security-flag.mjs";

test("matches named security problems and the /security command", () => {
  for (const text of [
    "Passing user input to new Function() here is remote code execution.",
    "Possible SSRF if the URL comes from the user",
    "/security please look at the token handling",
    "This is a security concern for hosted mode",
    "Looks like an auth bypass when the header is missing",
  ]) {
    assert.equal(isSecurityFlag(text), true, text);
  }
});

test("ignores ordinary review talk, eval vocabulary and quoted text", () => {
  for (const text of [
    "Run the evals again before merging",
    "nit: rename this variable",
    "Add security headers to the docs page?",
    "> Possible SSRF here\n\nThanks, fixed.",
    null,
  ]) {
    assert.equal(isSecurityFlag(text), false, String(text));
  }
});

const pr = { number: 12, html_url: "https://x/pull/12" };
const note = (login, type, body) => ({ user: { login, type }, body, html_url: "https://x/c/1" });

test("reads comments, reviews and the security label", () => {
  const flagged = note("dana", "User", "XSS in the widget title");
  assert.deepEqual(flagFromEvent("issue_comment", { issue: { ...pr, pull_request: {} }, comment: flagged }), {
    pr: { ...pr, pull_request: {} },
    url: "https://x/c/1",
    by: "dana",
  });
  assert.equal(flagFromEvent("pull_request_review", { pull_request: pr, review: flagged }).by, "dana");
  const label = flagFromEvent("pull_request_target", { pull_request: pr, label: { name: "security" }, sender: { login: "ed" } });
  assert.deepEqual(label, { pr, url: pr.html_url, by: "ed" });
});

test("skips bots, issues that are not PRs, and other labels", () => {
  const bot = note("coderabbitai[bot]", "Bot", "Potential SSRF");
  assert.equal(flagFromEvent("pull_request_review_comment", { pull_request: pr, comment: bot }), null);
  const human = note("dana", "User", "Potential SSRF");
  assert.equal(flagFromEvent("issue_comment", { issue: { number: 3 }, comment: human }), null);
  assert.equal(flagFromEvent("pull_request_target", { pull_request: pr, label: { name: "bug" }, sender: {} }), null);
});

// In-memory draft advisories; `list` returns everything, as the paginated client does.
// Any call outside the advisory endpoints fails the test.
function fakeGitHub(advisories = []) {
  let next = 1;
  const find = (path) => advisories.find((a) => a.ghsa_id === path.split("/")[2]);
  return {
    advisories,
    get: async (path) => ({ ...find(path) }),
    list: async (path) => {
      assert.equal(path, "/security-advisories?state=draft");
      return advisories.filter((a) => a.state === "draft").map((a) => ({ ...a }));
    },
    post: async (path, body) => {
      assert.equal(path, "/security-advisories");
      const advisory = { ghsa_id: `GHSA-${next}`, created_at: `2026-12-01T00:00:0${next++}Z`, state: "draft", ...body };
      advisories.push(advisory);
      return { ...advisory };
    },
    patch: async (path, body) => {
      assert.match(path, /^\/security-advisories\/GHSA-/);
      Object.assign(find(path), body);
      return {};
    },
  };
}

const flag = (by) => ({ pr: { number: 12 }, url: `https://x/c/${by}`, by });
const drafts = (gh) => gh.advisories.filter((a) => a.state === "draft");

test("opens one draft advisory for the first flag and adds later flags to it", async () => {
  const gh = fakeGitHub();
  await recordFlag(flag("dana"), gh, "sec", "MCPJam/inspector");
  await recordFlag(flag("ed"), gh, "sec", "MCPJam/inspector");
  assert.equal(gh.advisories.length, 1);
  const [advisory] = gh.advisories;
  assert.equal(advisory.summary, "Security flag on PR #12");
  assert.equal(advisory.state, "draft");
  assert.deepEqual(advisory.vulnerabilities, [{ package: { ecosystem: "other", name: "MCPJam/inspector" } }]);
  assert.match(advisory.description, /^@dana raised a possible security problem on #12: https:\/\/x\/c\/dana/);
  assert.match(advisory.description, /\*\*Owner:\*\* @sec/);
  assert.ok(advisory.description.endsWith("\n\nAnother flag from @ed: https://x/c/ed"));
});

test("a rerun of the same flag does not add it twice", async () => {
  const gh = fakeGitHub();
  await recordFlag(flag("dana"), gh, "", "MCPJam/inspector");
  await recordFlag(flag("ed"), gh, "", "MCPJam/inspector");
  const once = gh.advisories[0].description;
  await recordFlag(flag("ed"), gh, "", "MCPJam/inspector");
  assert.equal(gh.advisories[0].description, once);
});

test("a flag whose URL is a prefix of a recorded one is still added", async () => {
  const gh = fakeGitHub();
  await recordFlag({ ...flag("dana"), url: "https://x/c#discussion_r1000" }, gh, "", "MCPJam/inspector");
  await recordFlag({ ...flag("ed"), url: "https://x/c#discussion_r100" }, gh, "", "MCPJam/inspector");
  assert.ok(gh.advisories[0].description.endsWith("\n\nAnother flag from @ed: https://x/c#discussion_r100"));
});

test("two flags that both create a draft leave one draft holding both", async () => {
  const gh = fakeGitHub();
  // Hold each run's first lookup until both have looked, so neither sees the other's draft.
  const list = gh.list;
  let release;
  const bothLooked = new Promise((resolve) => (release = resolve));
  let lookups = 0;
  gh.list = async (path) => {
    const result = await list(path);
    if (++lookups <= 2) {
      if (lookups === 2) release();
      await bothLooked;
    }
    return result;
  };
  await Promise.all([
    recordFlag(flag("dana"), gh, "sec", "MCPJam/inspector"),
    recordFlag(flag("ed"), gh, "sec", "MCPJam/inspector"),
  ]);
  assert.deepEqual(drafts(gh).map((a) => a.ghsa_id), ["GHSA-1"]);
  assert.equal(gh.advisories.find((a) => a.ghsa_id === "GHSA-2").state, "closed");
  assert.ok(drafts(gh)[0].description.includes("https://x/c/dana"));
  assert.ok(drafts(gh)[0].description.includes("Another flag from @ed: https://x/c/ed"));
});

test("an append lost to a concurrent write is retried", async () => {
  const gh = fakeGitHub([
    { ghsa_id: "GHSA-9", created_at: "2026-12-01T00:00:00Z", state: "draft", summary: "Security flag on PR #12", description: "first" },
  ]);
  const patch = gh.patch;
  let dropped = false;
  gh.patch = async (path, body) => {
    if (dropped) return patch(path, body);
    dropped = true;
    return {};
  };
  await recordFlag(flag("ed"), gh, "", "MCPJam/inspector");
  assert.equal(gh.advisories[0].description, "first\n\nAnother flag from @ed: https://x/c/ed");
});

function eventFile(event) {
  const path = join(mkdtempSync(join(tmpdir(), "security-flag-")), "event.json");
  writeFileSync(path, JSON.stringify(event));
  return path;
}

const flaggedComment = {
  issue: { number: 12, html_url: "https://x/pull/12", pull_request: {} },
  comment: { user: { login: "dana", type: "User" }, body: "Possible SSRF here", html_url: "https://x/c/1" },
};

const env = (extra) => ({
  GITHUB_EVENT_NAME: "issue_comment",
  GITHUB_EVENT_PATH: eventFile(flaggedComment),
  GITHUB_REPOSITORY: "MCPJam/inspector",
  SECURITY_TRIAGE_OWNER: "sec",
  ...extra,
});

test("creates a draft advisory and never opens an issue or comments on the PR", async () => {
  const calls = [];
  let created = null;
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (method === "POST") created = { ghsa_id: "GHSA-1", created_at: "2026-12-01T00:00:00Z", ...JSON.parse(init.body) };
    const body = method === "POST" ? created : url.includes("?state=draft") ? (created ? [created] : []) : created;
    return new Response(JSON.stringify(body));
  };
  await main(env({ SECURITY_ADVISORY_TOKEN: "t" }), fetchImpl);
  assert.equal(created.summary, "Security flag on PR #12");
  assert.ok(calls.includes("POST https://api.github.com/repos/MCPJam/inspector/security-advisories"));
  for (const c of calls) {
    assert.match(c, /^[A-Z]+ https:\/\/api\.github\.com\/repos\/MCPJam\/inspector\/security-advisories([/?]|$)/);
  }
});

test("fails with a clear message when SECURITY_ADVISORY_TOKEN is missing", async () => {
  const fetchImpl = async () => assert.fail("no request may be sent without the token");
  await assert.rejects(main(env({}), fetchImpl), /SECURITY_ADVISORY_TOKEN is not set/);
});

test("a comment that raises no flag needs no token", async () => {
  const quiet = { ...flaggedComment, comment: { ...flaggedComment.comment, body: "nit: rename" } };
  await main(env({ GITHUB_EVENT_PATH: eventFile(quiet) }), async () => assert.fail("no request expected"));
});
