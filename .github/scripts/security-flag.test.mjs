import { test } from "node:test";
import assert from "node:assert/strict";
import {
  flagFrom,
  issueBody,
  issueTitle,
  triageIssueFor,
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

test("the issue names the owner and both SLA dates", () => {
  const body = issueBody(
    { pr: 9, url: "u", by: "b", how: "h" },
    new Date("2026-12-06T12:00:00Z"),
  );
  assert.match(body, /Owner: @chelojimenez/);
  assert.match(
    body,
    /Critical by 2026-12-13 \(7 days\), High by 2027-01-05 \(30 days\)/,
  );
  assert.equal(issueTitle(9), "Security flag on PR #9");
});

test("a PR's triage issue is the oldest open one with its exact title", () => {
  const issues = [
    { number: 31, title: "Security flag on PR #9" },
    { number: 30, title: "Security flag on PR #90" },
    { number: 12, title: "Security flag on PR #9" },
  ];
  assert.equal(triageIssueFor(issues, 9).number, 12);
  assert.equal(triageIssueFor(issues, 90).number, 30);
  assert.equal(triageIssueFor(issues, 7), undefined);
});
