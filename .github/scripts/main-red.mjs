/**
 * Reports Main Tests' result (main-tests.yml's `report` job).
 *
 * Pull requests run only part of the suite, so a break the rest of it catches
 * lands on main. When a Main Tests run fails, this opens one issue for the red
 * main, or comments on the one already open, with the failed jobs and the
 * commits merged since the last green run: the suspects. Slack hears once,
 * when main turns red. When a run passes, the issue is closed and Slack hears
 * that main is green again.
 */

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const ISSUE_TITLE = "Main is failing tests";
// The compare API returns at most this many commits.
const COMPARE_LIMIT = 250;

/** Short sha, title and PR number of each commit, newest first. */
export function suspects(commits) {
  return commits
    .map((c) => {
      const title = c.commit.message.split("\n")[0];
      const pr = / \(#(\d+)\)$/.exec(title)?.[1];
      return { sha: c.sha.slice(0, 9), title, pr: pr ? Number(pr) : null };
    })
    .reverse();
}

export function issueBody({ repo, server, runUrl, sha, lastGreen, failedJobs, commits }) {
  const commit = (s) => `[\`${s.slice(0, 9)}\`](${server}/${repo}/commit/${s})`;
  const lines = [
    `[Main Tests](${runUrl}) failed on ${commit(sha)}.`,
    "",
    "**Failed jobs**",
    ...(failedJobs.length ? failedJobs.map((j) => `- ${j}`) : ["- (none reported; see the run)"]),
    "",
    lastGreen
      ? `**Merged since the last green run** (${commit(lastGreen)}), newest first:`
      : "**No green Main Tests run yet**, so only this commit is listed:",
    ...suspects(commits).map((s) => `- \`${s.sha}\` ${s.pr ? `#${s.pr} ` : ""}${s.title}`),
  ];
  if (commits.length >= COMPARE_LIMIT) lines.push(`- (only the first ${COMPARE_LIMIT} are listed)`);
  lines.push(
    "",
    "Revert the culprit or fix forward. A flaky failure clears when the run is re-run or the next merge passes. This issue closes itself when Main Tests passes."
  );
  return lines.join("\n");
}

export function slackRed({ issueUrl, runUrl, failedJobs, commits }) {
  const prs = suspects(commits).map((s) => (s.pr ? `#${s.pr}` : s.sha));
  const shown = prs.slice(0, 8).join(", ") + (prs.length > 8 ? ` and ${prs.length - 8} more` : "");
  const jobs = failedJobs.slice(0, 3).join(", ") + (failedJobs.length > 3 ? ", …" : "");
  return `🔴 *main is failing tests* · ${jobs || "see the run"} · suspects: ${shown || "see the issue"} · <${issueUrl}|issue> · <${runUrl}|run>`;
}

export function slackGreen({ issueUrl, runUrl }) {
  return `✅ *main is green again* · <${runUrl}|run> · <${issueUrl}|issue> closed`;
}

function gh(args) {
  return execFileSync("gh", args, { encoding: "utf8" }).trim();
}

function ghJson(args) {
  return JSON.parse(gh(args));
}

async function postSlack(text) {
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token) {
    console.log("::warning::SLACK_DEPLOYS_BOT_TOKEN is not set, so Slack was not told.");
    return;
  }
  // Slack answers 200 even on an error, so `ok` is checked.
  const res = await fetch("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({ channel: process.env.SLACK_CHANNEL, text, unfurl_links: false }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await res.json();
  if (!body.ok) console.log(`::warning::Slack refused the post: ${body.error}`);
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const sha = process.env.GITHUB_SHA;
  const server = process.env.GITHUB_SERVER_URL;
  const runUrl = `${server}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`;
  const red = process.env.RESULT !== "success";

  const open = ghJson([
    "issue", "list", "--repo", repo, "--state", "open", "--author", "app/github-actions",
    "--search", `in:title "${ISSUE_TITLE}"`, "--json", "number,title,url", "--limit", "10",
  ]).find((i) => i.title === ISSUE_TITLE);

  if (!red) {
    if (!open) return;
    gh(["issue", "close", String(open.number), "--repo", repo, "--comment",
      `[Main Tests](${runUrl}) passed on \`${sha.slice(0, 9)}\`.`]);
    await postSlack(slackGreen({ issueUrl: open.url, runUrl }));
    return;
  }

  const failedJobs = ghJson([
    "api", "--paginate", "--slurp", `repos/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}/jobs?per_page=100`,
  ]).flatMap((page) => page.jobs).filter((j) => j.conclusion === "failure").map((j) => j.name);

  // Runs are one at a time, so the newest green one is at or behind this one.
  const lastGreen = ghJson([
    "api", `repos/${repo}/actions/workflows/main-tests.yml/runs?branch=main&status=success&per_page=1`,
  ]).workflow_runs[0]?.head_sha;
  let commits = [];
  if (lastGreen && lastGreen !== sha) {
    // File patches alone can exceed execFileSync's buffer after a long red streak.
    commits = ghJson([
      "api", `repos/${repo}/compare/${lastGreen}...${sha}`,
      "--jq", '[.commits[] | {sha, commit: {message: (.commit.message | split("\\n")[0])}}]',
    ]);
  }
  if (commits.length === 0) {
    commits = [ghJson(["api", `repos/${repo}/commits/${sha}`, "--jq", "{sha, commit: {message: .commit.message}}"])];
  }

  const body = issueBody({ repo, server, runUrl, sha, lastGreen, failedJobs, commits });
  if (open) {
    gh(["issue", "comment", String(open.number), "--repo", repo, "--body", body]);
    return;
  }
  const issueUrl = gh(["issue", "create", "--repo", repo, "--title", ISSUE_TITLE, "--body", body]);
  await postSlack(slackRed({ issueUrl, runUrl, failedJobs, commits }));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
