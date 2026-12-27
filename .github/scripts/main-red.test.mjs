import { test } from "node:test";
import assert from "node:assert/strict";
import { issueBody, slackGreen, slackRed, suspects } from "./main-red.mjs";

const commit = (sha, message) => ({ sha, commit: { message } });
// The compare API lists commits oldest first.
const commits = [
  commit("a".repeat(40), "chat: keep reasoning open (PLB-550) (#7755)\n\nbody"),
  commit("b".repeat(40), "Revert a direct push"),
  commit("c".repeat(40), "harness: one forwarding preparation (HARN-89) (#7738)"),
];
const base = {
  repo: "MCPJam/inspector",
  server: "https://github.com",
  runUrl: "https://github.com/MCPJam/inspector/actions/runs/1",
  sha: "c".repeat(40),
};

test("suspects are newest first, with the squash-merge PR number when there is one", () => {
  assert.deepEqual(suspects(commits), [
    { sha: "ccccccccc", title: "harness: one forwarding preparation (HARN-89) (#7738)", pr: 7738 },
    { sha: "bbbbbbbbb", title: "Revert a direct push", pr: null },
    { sha: "aaaaaaaaa", title: "chat: keep reasoning open (PLB-550) (#7755)", pr: 7755 },
  ]);
});

test("the issue names the run, the failed jobs and every suspect since the last green run", () => {
  const body = issueBody({
    ...base,
    lastGreen: "9".repeat(40),
    failedJobs: ["tests / Inspector Tests 3/6", "tests / E2E Smoke (Playwright)"],
    commits,
  });
  assert.match(body, /\[Main Tests\]\(https:\/\/github\.com\/MCPJam\/inspector\/actions\/runs\/1\) failed on/);
  assert.match(body, /- tests \/ Inspector Tests 3\/6\n- tests \/ E2E Smoke/);
  assert.match(body, /last green run\*\* \(\[`999999999`\]/);
  assert.match(body, /- `ccccccccc` #7738 harness/);
  assert.match(body, /- `bbbbbbbbb` Revert a direct push/);
  assert.doesNotMatch(body, /only the first/);
});

test("without a green run yet, the issue says only this commit is listed", () => {
  const body = issueBody({ ...base, lastGreen: undefined, failedJobs: [], commits: commits.slice(2) });
  assert.match(body, /No green Main Tests run yet/);
  assert.match(body, /none reported; see the run/);
});

test("a compare at its 250-commit limit says the list is cut", () => {
  const many = Array.from({ length: 250 }, (_, i) => commit(String(i).padStart(40, "0"), `c${i}`));
  assert.match(issueBody({ ...base, lastGreen: "9".repeat(40), failedJobs: [], commits: many }), /only the first 250/);
});

test("Slack gets one short line: jobs, suspects, issue and run", () => {
  const text = slackRed({
    issueUrl: "https://github.com/MCPJam/inspector/issues/9",
    runUrl: base.runUrl,
    failedJobs: ["a", "b", "c", "d"],
    commits,
  });
  assert.equal(
    text,
    "🔴 *main is failing tests* · a, b, c, … · suspects: #7738, bbbbbbbbb, #7755 · <https://github.com/MCPJam/inspector/issues/9|issue> · <https://github.com/MCPJam/inspector/actions/runs/1|run>"
  );
  assert.equal(
    slackGreen({ issueUrl: "u", runUrl: "r" }),
    "✅ *main is green again* · <r|run> · <u|issue> closed"
  );
});

test("more than eight suspects are counted, not listed", () => {
  const many = Array.from({ length: 11 }, (_, i) => commit(String(i).padStart(40, "0"), `t (#${i + 1})`));
  assert.match(slackRed({ issueUrl: "u", runUrl: "r", failedJobs: [], commits: many }), /#11, #10, .*#4 and 3 more/);
});
