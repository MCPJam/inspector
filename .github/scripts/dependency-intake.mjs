/**
 * Dependency intake gate (dependency-intake.yml, STI-292).
 *
 * Dependabot reports known CVEs and nothing else, so a package whose
 * documented behaviour is dangerous (gray-matter running `---js` front matter
 * as code, STI-272) arrives with no review step. This lists the packages a PR
 * adds to any package.json and fails until the PR description has a
 * "Dependency intake:" block naming each of them and someone other than the
 * author has approved the current head. Version bumps of names already present
 * don't count, so Dependabot PRs pass on their own.
 */

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const MARKER = "Dependency intake:";
// The ten questions the block answers (draft v0.1, pending approval).
const CHECKLIST_URL =
  "https://app.kestral.ai/workspace/yhNILB2/documents/1dXMIB2A";
const SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];
// Our own published packages and workspaces carry no third-party risk.
const OWN_SCOPE = "@mcpjam/";

/** Names in `head` that appear in no dependency section of `base`, sorted. */
export function addedDependencies(base, head) {
  const before = new Set(SECTIONS.flatMap((s) => Object.keys(base[s] ?? {})));
  const added = new Set(
    SECTIONS.flatMap((s) => Object.keys(head[s] ?? {})).filter(
      (name) => !before.has(name) && !name.startsWith(OWN_SCOPE),
    ),
  );
  return [...added].sort();
}

/** Why the PR can't merge yet; empty when it can. */
export function problems({ added, body, author, headSha, reviews }) {
  if (added.length === 0) return [];
  const found = [];
  const text = body ?? "";
  const at = text.toLowerCase().indexOf(MARKER.toLowerCase());
  if (at === -1) {
    found.push(
      `The PR description has no "${MARKER}" block answering the intake checklist.`,
    );
  } else {
    const missing = added.filter((name) => !text.slice(at).includes(name));
    if (missing.length > 0)
      found.push(`The "${MARKER}" block does not name ${missing.join(", ")}.`);
  }
  // Reviews arrive oldest first; a later change request or dismissal replaces an approval.
  const latest = new Map();
  for (const r of reviews) {
    if (r.state !== "COMMENTED" && r.state !== "PENDING")
      latest.set(r.user.login, r);
  }
  const approved = [...latest.values()].some(
    (r) =>
      r.state === "APPROVED" &&
      r.commit_id === headSha &&
      r.user.login !== author &&
      r.user.type !== "Bot",
  );
  if (!approved)
    found.push(
      "No one other than the author has approved the current head commit.",
    );
  return found;
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

/** Added names per changed package.json between HEAD^1 (the base) and HEAD. */
function scan() {
  const changes = git([
    "diff",
    "--name-status",
    "--no-renames",
    "HEAD^1",
    "HEAD",
  ])
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\t"))
    .filter(
      ([status, path]) =>
        status !== "D" &&
        (path === "package.json" || path.endsWith("/package.json")),
    );
  return changes.flatMap(([status, path]) => {
    const head = JSON.parse(git(["show", `HEAD:${path}`]));
    const base =
      status === "A" ? {} : JSON.parse(git(["show", `HEAD^1:${path}`]));
    return addedDependencies(base, head).map((name) => ({ name, path }));
  });
}

function main() {
  const entries = scan();
  const added = [...new Set(entries.map((e) => e.name))].sort();
  appendFileSync(process.env.GITHUB_OUTPUT, `count=${added.length}\n`);
  if (added.length === 0) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, "No new dependencies.\n");
    return;
  }

  const reviews = JSON.parse(
    execFileSync(
      "gh",
      [
        "api",
        "--paginate",
        "--slurp",
        `repos/${process.env.GITHUB_REPOSITORY}/pulls/${process.env.PR_NUMBER}/reviews?per_page=100`,
      ],
      { encoding: "utf8" },
    ),
  ).flat();
  const found = problems({
    added,
    body: process.env.PR_BODY,
    author: process.env.PR_AUTHOR,
    headSha: process.env.PR_HEAD_SHA,
    reviews,
  });

  const lines = [
    "### New dependencies",
    "",
    ...entries.map((e) => `- \`${e.name}\` in \`${e.path}\``),
    "",
    `Answer the intake checklist (${CHECKLIST_URL}) in a "${MARKER}" block in the PR description, naming each package, and get an approval from someone other than the author.`,
    "",
    ...(found.length > 0
      ? ["### Still missing", "", ...found.map((p) => `- ${p}`)]
      : ["Intake recorded and approved."]),
  ];
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
  for (const p of found) console.error(`::error::${p}`);
  if (found.length > 0) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
