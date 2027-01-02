import { test } from "node:test";
import assert from "node:assert/strict";
import {
  flagFrom,
  issueBody,
  issueTitle,
  routeFlag,
  triageIssueFor,
  triageRepo,
} from "./security-flag.mjs";

const comment = (body, { type = "User", association = "MEMBER" } = {}) => ({
  pull_request: { number: 7726 },
  comment: {
    body,
    html_url: "https://github.com/o/r/pull/7726#discussion_r1",
    author_association: association,
    user: { login: "weimar", type },
  },
});

test("a member's review comment with a keyword is a flag", () => {
  assert.deepEqual(
    flagFrom(
      "pull_request_review_comment",
      comment("This `---js` path is a code execution risk"),
    ),
    {
      pr: 7726,
      url: "https://github.com/o/r/pull/7726#discussion_r1",
      by: "weimar",
      how: 'the keyword "code execution"',
    },
  );
});

test("ordinary words, bots and first-time commenters raise nothing", () => {
  assert.equal(
    flagFrom("pull_request_review_comment", comment("Rename this eval helper")),
    null,
  );
  assert.equal(
    flagFrom(
      "pull_request_review_comment",
      comment("Possible SSRF here", { type: "Bot" }),
    ),
    null,
  );
  assert.equal(
    flagFrom(
      "pull_request_review_comment",
      comment("Possible SSRF here", { association: "NONE" }),
    ),
    null,
  );
  assert.equal(
    flagFrom(
      "pull_request_review_comment",
      comment("Ran a securityless smoke test"),
    ),
    null,
  );
});

test("a PR conversation comment and a review body are read from their own payloads", () => {
  const conversation = {
    issue: { number: 12 },
    comment: comment("GHSA-qcq2-pq67-fqcm applies").comment,
  };
  assert.equal(flagFrom("issue_comment", conversation).pr, 12);
  const review = {
    pull_request: { number: 13 },
    review: { ...comment("").comment, body: null },
  };
  assert.equal(flagFrom("pull_request_review", review), null);
  review.review.body = "Blocking: vulnerable to XSS";
  assert.equal(
    flagFrom("pull_request_review", review).how,
    'the keyword "vulnerable"',
  );
});

test("the security label is a flag from whoever applied it", () => {
  const payload = {
    pull_request: { number: 9, html_url: "https://github.com/o/r/pull/9" },
    sender: { login: "chelojimenez" },
  };
  assert.deepEqual(flagFrom("pull_request_target", payload), {
    pr: 9,
    url: "https://github.com/o/r/pull/9",
    by: "chelojimenez",
    how: "the `security` label",
  });
});

test("the issue names the PR with its repo, the owner and both SLA dates", () => {
  const body = issueBody(
    { source: "o/r", pr: 9, url: "u", by: "b", how: "h" },
    new Date("2026-12-06T12:00:00Z"),
  );
  assert.match(body, /^@b raised a security flag on o\/r#9 with h: u$/m);
  assert.match(body, /Owner: @chelojimenez/);
  assert.match(
    body,
    /Critical by 2026-12-13 \(7 days\), High by 2027-01-05 \(30 days\)/,
  );
  assert.equal(issueTitle({ source: "o/r", pr: 9 }), "Security flag on o/r#9");
});

test("a PR's triage issue is the oldest open one with its exact title", () => {
  const issues = [
    { number: 31, title: "Security flag on o/r#9" },
    { number: 30, title: "Security flag on o/r#90" },
    { number: 12, title: "Security flag on o/r#9" },
    { number: 5, title: "Security flag on o/other#9" },
  ];
  assert.equal(triageIssueFor(issues, { source: "o/r", pr: 9 }).number, 12);
  assert.equal(triageIssueFor(issues, { source: "o/r", pr: 90 }).number, 30);
  assert.equal(triageIssueFor(issues, { source: "o/r", pr: 7 }), undefined);
});

test("the triage repo must be set, reachable with the token, and private", () => {
  const isPrivate = (answer) => (args) => {
    assert.deepEqual(args, ["api", "repos/o/private", "--jq", ".private"]);
    return answer;
  };
  const env = { SECURITY_TRIAGE_REPO: "o/private", GH_TOKEN: "t" };
  assert.equal(triageRepo(env, isPrivate("true")), "o/private");
  for (const missing of ["SECURITY_TRIAGE_REPO", "GH_TOKEN"]) {
    assert.throws(
      () => triageRepo({ ...env, [missing]: "" }, isPrivate("true")),
      /Set the SECURITY_TRIAGE_REPO variable and the SECURITY_TRIAGE_TOKEN secret/,
    );
  }
  assert.throws(
    () => triageRepo(env, isPrivate("false")),
    /o\/private is not private/,
  );
});

// Stands in for `gh`: lookups return `lookups` in order and the create opens #31.
function scriptedGh(lookups, { failComment = false } = {}) {
  const calls = [];
  const writes = [];
  const run = (args) => {
    calls.push(args[0] === "api" ? "lookup" : `${args[1]} ${args[2]}`);
    if (args[0] === "api") return lookups.shift();
    writes.push(args);
    if (args[1] === "create") return "https://github.com/o/r/issues/31";
    if (args[1] === "comment" && failComment) throw new Error("gh: HTTP 502");
    return "";
  };
  return { run, calls, writes };
}

// Both flags missed the lookup; #12 and #31 now exist for PR #9.
const raced = () => [
  "",
  [12, 31]
    .map((number) =>
      JSON.stringify({ number, title: "Security flag on o/r#9" }),
    )
    .join("\n"),
];
const flag = { source: "o/r", pr: 9, url: "u", by: "b", how: "h" };

test("the issue opens in the triage repo and links the flag without its text", () => {
  const gh = scriptedGh(["", ""]);
  routeFlag("o/private", flag, gh.run);
  const create = gh.writes[0];
  assert.deepEqual(create.slice(0, 4), [
    "issue",
    "create",
    "--repo",
    "o/private",
  ]);
  assert.equal(create[create.indexOf("--title") + 1], "Security flag on o/r#9");
  assert.match(create[create.indexOf("--body") + 1], /on o\/r#9 with h: u\n/);
});

test("a duplicate issue closes only after its flag moves to the earlier issue", () => {
  const gh = scriptedGh(raced());
  routeFlag("o/private", flag, gh.run);
  assert.deepEqual(gh.calls, [
    "lookup",
    "create --repo",
    "lookup",
    "comment 12",
    "close 31",
  ]);
});

test("a failed move leaves the duplicate issue open", () => {
  const gh = scriptedGh(raced(), { failComment: true });
  assert.throws(() => routeFlag("o/private", flag, gh.run), /HTTP 502/);
  assert.ok(!gh.calls.includes("close 31"));
});

// The comment Snyk posted on MCPJam/mcpjam-backend#3349 from a member's account.
const SNYK_PASSED = [
  "### :white_check_mark: **Snyk checks have passed. No issues have been found so far.**",
  "",
  "| Status | Scan Engine | Critical | High | Medium | Low | Total (0) |",
  "|---|---|---|---|---|---|---|",
  "| :white_check_mark: | Open Source Security| 0 | 0 | 0 | 0 | [ 0 issues](https://app.snyk.io/org/o/pr-checks/1?source=prChecksComment) |",
  "",
  ":computer: Catch issues earlier using the plugins for [VS Code](https://marketplace.visualstudio.com/items?itemName=snyk-security.snyk-vulnerability-scanner).",
].join("\n");

test("Snyk's check summary from a member's account raises nothing", () => {
  const snyk = {
    issue: { number: 3349 },
    comment: comment(SNYK_PASSED).comment,
  };
  assert.equal(flagFrom("issue_comment", snyk), null);
  assert.equal(
    flagFrom("issue_comment", {
      ...snyk,
      action: "edited",
      changes: { body: { from: "" } },
    }),
    null,
  );
});

const edited = (from, to) => ({
  ...comment(to),
  action: "edited",
  changes: from === undefined ? {} : { body: { from } },
});

test("an edit flags only when it adds the keyword", () => {
  assert.equal(
    flagFrom(
      "pull_request_review_comment",
      edited("LGTM", "Wait, this route is SSRF-able"),
    ).how,
    'the keyword "SSRF"',
  );
  assert.equal(
    flagFrom(
      "pull_request_review_comment",
      edited("Possible SSRF", "Possible SSRF here"),
    ),
    null,
  );
  assert.equal(
    flagFrom("pull_request_review_comment", edited(undefined, "Possible SSRF")),
    null,
  );
  const review = {
    pull_request: { number: 13 },
    review: comment("Blocking: XSS").comment,
    action: "edited",
    changes: { body: { from: null } },
  };
  assert.equal(
    flagFrom("pull_request_review", review).how,
    'the keyword "XSS"',
  );
});
