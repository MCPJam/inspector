#!/usr/bin/env node
/**
 * The slop ratchet: fail when a change adds more of a rule than it removes.
 *
 * It compares each changed source file at `--base` with the working tree and
 * sums the difference per rule. Summing over the whole change, not per file,
 * keeps moves and splits neutral: code that leaves one file and lands in
 * another nets to zero. Comparing against the base commit, rather than a
 * committed baseline file, means two PRs that each pass cannot drift a
 * baseline out of date when both merge.
 *
 *   node scripts/slop/ratchet.mjs                 # vs merge-base with origin/main
 *   node scripts/slop/ratchet.mjs --base HEAD^1   # CI: the PR merge commit's base
 *
 * In the default mode, --ignore-untracked FILE skips the untracked paths
 * listed in FILE, one per line, and --tracked-only skips untracked files
 * altogether. The Stop hook uses them so untracked files that were already
 * there when the turn began, such as a person's scratch work, are not
 * reported as the agent's change.
 *
 * SLOP_WAIVER=true reports the same result and exits 0. CI sets it from the
 * `slop-waiver` label, which a CODEOWNER applies with a reason in the PR.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { mergedFile, pendingMerge } from "./merge.mjs";
import { isClientTest, testAdvice } from "./test-advice.mjs";
import { RULES, countFile, isMeasuredFile } from "./rules.mjs";

function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    // Piped, so a path missing at a ref fails readAt() quietly instead of
    // printing `fatal: path ... exists on disk, but not in <ref>`.
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export const WORKTREE = "worktree";
export const INDEX = "index";

function argValue(argv, name) {
  const index = argv.indexOf(name);
  return index !== -1 && argv[index + 1] ? argv[index + 1] : undefined;
}

function readPathList(file) {
  if (!file) return undefined;
  return new Set(readFileSync(file, "utf8").split("\n").filter(Boolean));
}

/**
 * A merge made by GitHub's "Update branch" button. Matching the committer
 * as well as the message keeps an ordinary local merge of a feature branch
 * from passing as one.
 */
function isUpdateBranchMerge(merge) {
  const [committer, subject] = git([
    "log",
    "-1",
    "--no-show-signature",
    "--format=%ce%n%s",
    merge,
  ]).split("\n");
  return (
    committer === "noreply@github.com" &&
    subject.startsWith("Merge branch 'main' into ")
  );
}

/**
 * origin/main, unless `ref` took a newer main through GitHub's "Update
 * branch". Where origin/main stops moving, as in a security-advisory fork,
 * that merge brings the newest main there is; comparing with the stale ref
 * would charge the branch with everything main did since. Any other merge
 * that contains origin/main may bring a feature branch built on it, whose
 * changes must still count. A merged commit reachable from origin/main
 * needs no case of its own: the origin/main fallback already covers it.
 */
function mainFor(ref) {
  const merges = git([
    "rev-list",
    "--first-parent",
    "--merges",
    `origin/main..${ref}`,
  ]).split("\n");
  // Newest first, so the latest main the branch merged wins.
  for (const merge of merges.filter(Boolean)) {
    if (!isUpdateBranchMerge(merge)) continue;
    const merged = `${merge}^2`;
    const contains = spawnSync("git", [
      "merge-base",
      "--is-ancestor",
      "origin/main",
      merged,
    ]);
    if (contains.status === 0) return merged;
  }
  return "origin/main";
}

/**
 * What the change is compared against, and what it is:
 *   default:      base = merge-base with origin/main, change = the working
 *                 tree plus untracked files (CI and the Stop hook).
 *   --staged:     base = HEAD, change = what is staged (git pre-commit).
 *                 Concluding a merge, each file is measured from the
 *                 three-way merge of both parents instead, so the commit is
 *                 charged only for what its resolution adds, however stale
 *                 origin/main is.
 *   --head REF:   base = merge-base of REF with mainFor(REF), change = REF
 *                 (git pre-push).
 * --base REF overrides the base in every mode.
 */
export function resolveScope(argv) {
  const staged = argv.includes("--staged");
  const head = staged ? INDEX : (argValue(argv, "--head") ?? WORKTREE);
  const base =
    argValue(argv, "--base") ??
    (staged
      ? "HEAD"
      : head === WORKTREE
        ? git(["merge-base", "HEAD", "origin/main"]).trim()
        : git(["merge-base", head, mainFor(head)]).trim());
  const merge =
    staged && !argValue(argv, "--base") ? pendingMerge() : undefined;
  return { base, head, merge };
}

export function changedPaths(
  base,
  head,
  { trackedOnly = false, ignoreUntracked, includeTests = false } = {},
) {
  const reviewed = (path) => isMeasuredFile(path) || (includeTests && isClientTest(path));
  if (head === WORKTREE) {
    const tracked = git(["diff", "--name-only", "--no-renames", "-z", base])
      .split("\0")
      .filter(Boolean);
    const untracked = trackedOnly
      ? []
      : git(["ls-files", "--others", "--exclude-standard", "-z"])
          .split("\0")
          .filter((path) => path && !ignoreUntracked?.has(path));
    return [...new Set([...tracked, ...untracked])].filter(reviewed);
  }
  const range = head === INDEX ? ["--cached", base] : [base, head];
  return git(["diff", "--name-only", "--no-renames", "-z", ...range])
    .split("\0")
    .filter((path) => path && reviewed(path));
}

/** `path` at `ref`; an empty ref reads the index. Missing reads as empty. */
function readAt(ref, path) {
  try {
    return git(["show", `${ref}:${path}`]);
  } catch {
    // Not there: added since the base, or deleted in the change.
    return "";
  }
}

function readChanged(head, path) {
  if (head === WORKTREE) {
    return existsSync(path) ? readFileSync(path, "utf8") : "";
  }
  return readAt(head === INDEX ? "" : head, path);
}

export function compare(base, head = WORKTREE, options = {}) {
  const { merge } = options;
  const deltas = Object.fromEntries(RULES.map((rule) => [rule.id, 0]));
  const increases = [];
  const advice = [];
  const scope = { ...options, includeTests: true };
  let paths = changedPaths(base, head, scope);
  let matchesParent = () => false;
  if (merge) {
    // A file staged exactly as one parent has it adds nothing, but it can
    // still drop what the other parent added, and that removal counts.
    const fromOurs = new Set(paths);
    const fromTheirs = new Set(changedPaths(merge.theirs, head, scope));
    // Skip a file only one side changed and staged as that side has it: its
    // three-way merge is the staged copy. That is most of a merge of main.
    const byOurs = new Set(changedPaths(merge.base, "HEAD", scope));
    const byTheirs = new Set(changedPaths(merge.base, merge.theirs, scope));
    paths = [...new Set([...fromOurs, ...fromTheirs])].filter(
      (path) =>
        (fromTheirs.has(path) || byOurs.has(path)) &&
        (fromOurs.has(path) || byTheirs.has(path)),
    );
    matchesParent = (path) => !fromOurs.has(path) || !fromTheirs.has(path);
  }
  const readBefore = (path) =>
    merge ? mergedFile(merge, path) : readAt(base, path);
  for (const path of paths) {
    if (isClientTest(path)) {
      // Advice only reports increases, which a parent's own copy never has.
      if (matchesParent(path)) continue;
      advice.push(...testAdvice(path, readBefore(path), readChanged(head, path)));
      continue;
    }
    const before = countFile(path, readBefore(path));
    const after = countFile(path, readChanged(head, path));
    for (const rule of RULES) {
      const delta = after[rule.id] - before[rule.id];
      if (delta > 0 && matchesParent(path)) continue;
      deltas[rule.id] += delta;
      if (delta > 0) increases.push({ path, rule: rule.id, delta });
    }
  }
  return { deltas, increases, advice };
}

function report({ deltas, increases, advice }, waived) {
  const failing = RULES.filter((rule) => deltas[rule.id] > 0);
  const lines = ["## Slop ratchet", ""];
  lines.push("| Rule | Net change |", "|---|---|");
  for (const rule of RULES) {
    const delta = deltas[rule.id];
    const shown = delta > 0 ? `**+${delta}**` : String(delta);
    lines.push(`| ${rule.label} | ${shown} |`);
  }
  if (failing.length) {
    lines.push("", "Files that added to a rising rule:", "");
    for (const { path, rule, delta } of increases) {
      if (deltas[rule] > 0) lines.push(`- \`${path}\`: ${rule} +${delta}`);
    }
    for (const rule of failing) {
      if (rule.fix) lines.push("", `${rule.label}: ${rule.fix}`);
    }
    lines.push(
      "",
      waived
        ? "Waived by the `slop-waiver` label."
        : "Remove the additions, or remove as many elsewhere in the same change. A CODEOWNER can apply `slop-waiver` with a reason.",
    );
  } else {
    lines.push("", "No rule went up.");
  }
  if (advice.length) lines.push("", "### Test advice (non-blocking)", "", ...advice);
  const text = lines.join("\n");
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  }
  return failing.length > 0 && !waived ? 1 : 0;
}

// Compared as URLs: on Windows argv[1] is a `C:\` path, not a `file:` URL.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const argv = process.argv.slice(2);
    const { base, head, merge } = resolveScope(argv);
    const waived = process.env.SLOP_WAIVER === "true";
    process.exitCode = report(
      compare(base, head, {
        merge,
        trackedOnly: argv.includes("--tracked-only"),
        ignoreUntracked: readPathList(argValue(argv, "--ignore-untracked")),
      }),
      waived,
    );
  } catch (error) {
    // Exit 1 means a rule went up. A check that could not run (no base to
    // compare with, git failed) exits 2, so the Stop hook in hook.mjs lets
    // the turn end instead of blocking it with an empty report.
    console.error(error.message);
    process.exitCode = 2;
  }
}
