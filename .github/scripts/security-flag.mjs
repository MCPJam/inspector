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
const DAY = 24 * 60 * 60 * 1000;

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
  const match = KEYWORDS.exec(item.body ?? "");
  if (!match) return null;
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

function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const flag = flagFrom(
    process.env.GITHUB_EVENT_NAME,
    JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")),
  );
  if (!flag) return;

  const open = JSON.parse(
    gh([
      "issue",
      "list",
      "--repo",
      repo,
      "--label",
      TRIAGE_LABEL,
      "--state",
      "open",
      "--limit",
      "200",
      "--json",
      "number,title",
    ]),
  ).find((i) => i.title === issueTitle(flag.pr));
  if (open) {
    gh([
      "issue",
      "comment",
      String(open.number),
      "--repo",
      repo,
      "--body",
      `@${flag.by} raised another flag with ${flag.how}: ${flag.url}`,
    ]);
    return;
  }
  const url = gh([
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
  console.log(`Opened ${url}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
