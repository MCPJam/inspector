/**
 * Security flag triage (security-flag.yml, STI-293).
 *
 * A reviewer flagged the `---js` eval in a PR comment and nobody answered;
 * the bug shipped (STI-272). This turns a `security` label on a PR,
 * or a security keyword in a PR comment or review, into an issue labelled
 * `security-triage` and assigned to the triage owner, with the remediation SLA.
 * Later flags on the same PR are added to its open issue. The issue links to
 * the comment and never copies its text.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const TRIAGE_LABEL = "security-triage";
const OWNER = "chelojimenez";
// Review bots mention "security" in most reviews; only people raise flags.
// First-time commenters (NONE, FIRST_TIMER) are left to private vulnerability reporting.
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR", "CONTRIBUTOR"]);
const KEYWORDS =
  /\b(security|vulnerab\w*|exploit\w*|CVE-\d{4}-\d+|GHSA(-[a-z0-9]{4}){3}|RCE|SSRF|XSS|code execution|auth bypass|privilege escalation)\b/i;
// Snyk's PR check summary comes from a member's own account and names
// "Open Source Security", so it would flag nearly every PR.
const SNYK_CHECK = /^#+[^\n]*Snyk checks have /;
const DAY = 24 * 60 * 60 * 1000;

function keywordIn(body) {
  if (!body || SNYK_CHECK.test(body)) return null;
  return KEYWORDS.exec(body);
}

/** The flag an event raises, or null when it raises none. */
export function flagFrom(eventName, payload) {
  if (eventName === "pull_request_target") {
    return {
      pr: payload.pull_request.number,
      url: payload.pull_request.html_url,
      by: payload.sender.login,
      how: "the `security` label",
    };
  }
  const item =
    eventName === "pull_request_review" ? payload.review : payload.comment;
  const pr =
    eventName === "issue_comment"
      ? payload.issue.number
      : payload.pull_request.number;
  if (item.user.type === "Bot" || !TRUSTED.has(item.author_association))
    return null;
  const match = keywordIn(item.body);
  if (!match) return null;
  // An edit flags only when it adds the keyword, so editing a flagged comment
  // posts nothing new.
  const before = payload.changes?.body;
  if (payload.action === "edited" && (!before || keywordIn(before.from)))
    return null;
  return {
    pr,
    url: item.html_url,
    by: item.user.login,
    how: `the keyword "${match[0]}"`,
  };
}

export function issueTitle(pr) {
  return `Security flag on PR #${pr}`;
}

/** The PR's triage issue among `issues`: the oldest if a race opened two. */
export function triageIssueFor(issues, pr) {
  return issues
    .filter((i) => i.title === issueTitle(pr))
    .sort((a, b) => a.number - b.number)[0];
}

export function issueBody({ pr, url, by, how }, now) {
  const by7 = new Date(now.getTime() + 7 * DAY).toISOString().slice(0, 10);
  const by30 = new Date(now.getTime() + 30 * DAY).toISOString().slice(0, 10);
  return [
    `@${by} raised a security flag on #${pr} with ${how}: ${url}`,
    "",
    `Owner: @${OWNER}. Answer the flag on the PR, then set a severity here.`,
    `Remediation SLA from ${now.toISOString().slice(0, 10)}: Critical by ${by7} (7 days), High by ${by30} (30 days).`,
    "If it is a real vulnerability, move the details to a private security advisory and keep this issue to a link.",
  ].join("\n");
}

function gh(args) {
  return execFileSync("gh", args, { encoding: "utf8" }).trim();
}

// --paginate reads every open triage issue, not only the first page.
// The issues endpoint also lists pull requests; only issues are triage issues.
function openTriageIssues(repo, run) {
  return run([
    "api",
    "--paginate",
    `repos/${repo}/issues?labels=${TRIAGE_LABEL}&state=open&per_page=100`,
    "--jq",
    ".[] | select(.pull_request == null) | {number, title} | @json",
  ])
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function addFlag(repo, issue, flag, run) {
  run([
    "issue",
    "comment",
    String(issue),
    "--repo",
    repo,
    "--body",
    `@${flag.by} raised another flag with ${flag.how}: ${flag.url}`,
  ]);
}

function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const flag = flagFrom(
    process.env.GITHUB_EVENT_NAME,
    JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")),
  );
  if (!flag) return;

  routeFlag(repo, flag);
}

/** Adds `flag` to its PR's triage issue, opening the issue if there is none. */
export function routeFlag(repo, flag, run = gh) {
  const open = triageIssueFor(openTriageIssues(repo, run), flag.pr);
  if (open) {
    addFlag(repo, open.number, flag, run);
    return;
  }
  const url = run([
    "issue",
    "create",
    "--repo",
    repo,
    "--title",
    issueTitle(flag.pr),
    "--label",
    TRIAGE_LABEL,
    "--assignee",
    OWNER,
    "--body",
    issueBody(flag, new Date()),
  ]);
  // Two flags on one PR can both miss the lookup and both create an issue.
  // The later issue closes and its flag moves to the earlier one.
  const created = Number(url.split("/").pop());
  const first = triageIssueFor(openTriageIssues(repo, run), flag.pr);
  if (first && first.number < created) {
    addFlag(repo, first.number, flag, run);
    run([
      "issue",
      "close",
      String(created),
      "--repo",
      repo,
      "--comment",
      `Duplicate of #${first.number}.`,
    ]);
    return;
  }
  console.log(`Opened ${url}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
