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
 * A rule marked `warnOnly` never fails the change: its additions are listed
 * and, in GitHub Actions, shown as warnings on the lines they are on.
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
import { isClientTest, testAdvice } from "./test-advice.mjs";
import { RULES, countFile, isMeasuredFile } from "./rules.mjs";

function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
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
 * The base for --staged: HEAD, except while concluding a merge. The commit
 * about to be made then merges HEAD and MERGE_HEAD, so this returns that
 * merge's merge-base with origin/main, the base CI compares it with. Merging
 * main thus checks the branch's own change, not every file main changed
 * since the branch point.
 */
export function stagedBase() {
  const merging =
    spawnSync("git", ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).status ===
    0;
  if (!merging) return "HEAD";
  return git(["merge-base", "origin/main", "HEAD", "MERGE_HEAD"]).trim();
}

/**
 * What the change is compared against, and what it is:
 *   default:      base = merge-base with origin/main, change = the working
 *                 tree plus untracked files (CI and the Stop hook).
 *   --staged:     base = stagedBase(), change = what is staged (git
 *                 pre-commit).
 *   --head REF:   base = merge-base of REF with origin/main, change = REF
 *                 (git pre-push).
 * --base REF overrides the base in every mode.
 */
export function resolveScope(argv) {
  const staged = argv.includes("--staged");
  const head = staged ? INDEX : (argValue(argv, "--head") ?? WORKTREE);
  const base =
    argValue(argv, "--base") ??
    (staged
      ? stagedBase()
      : git([
          "merge-base",
          head === WORKTREE ? "HEAD" : head,
          "origin/main",
        ]).trim());
  return { base, head };
}

function diffRange(base, head) {
  if (head === WORKTREE) return [base];
  return head === INDEX ? ["--cached", base] : [base, head];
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
  return git([
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    ...diffRange(base, head),
  ])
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

const linesOf = (offsets, text) =>
  offsets.map((offset) => text.slice(0, offset).split("\n").length);

/**
 * Lines of `path` where `rule` counts something it did not count there
 * before: on an added or edited line, or on a line the change left alone but
 * that the rule passed until now.
 */
function newLines(rule, path, base, head, before, after) {
  const known = new Set(linesOf(rule.find(before, path), before));
  const diff = git([
    "diff",
    "-U0",
    "--no-color",
    "--no-ext-diff",
    "--no-renames",
    ...diffRange(base, head),
    "--",
    path,
  ]);
  const hunks = [
    ...diff.matchAll(/^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm),
  ].map(([, removed = 1, start, added = 1]) => ({
    start: Number(start),
    added: Number(added),
    shift: Number(removed) - Number(added),
  }));
  return linesOf(rule.find(after, path), after).filter((line) => {
    const above = hunks.filter(({ start }) => start < line);
    const edited = hunks.some(
      ({ start, added }) => start <= line && line < start + added,
    );
    const was = above.reduce((n, { shift }) => n + shift, line);
    return edited || !known.has(was);
  });
}

export function compare(base, head = WORKTREE, options = {}) {
  const deltas = Object.fromEntries(RULES.map((rule) => [rule.id, 0]));
  const increases = [];
  const warnings = [];
  const advice = [];
  for (const path of changedPaths(base, head, { ...options, includeTests: true })) {
    if (isClientTest(path)) {
      advice.push(...testAdvice(path, readAt(base, path), readChanged(head, path)));
      continue;
    }
    const textBefore = readAt(base, path);
    const textAfter = readChanged(head, path);
    const before = countFile(path, textBefore);
    const after = countFile(path, textAfter);
    for (const rule of RULES) {
      const delta = after[rule.id] - before[rule.id];
      deltas[rule.id] += delta;
      if (delta <= 0) continue;
      if (rule.warnOnly) {
        for (const line of newLines(rule, path, base, head, textBefore, textAfter)) {
          warnings.push({ path, line, rule });
        }
      } else increases.push({ path, rule: rule.id, delta });
    }
  }
  return { deltas, increases, warnings, advice };
}

/** A GitHub Actions command that shows a warning on a line of the PR's diff. */
function annotation({ path, line, rule }) {
  const data = (text) =>
    text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  const file = data(path).replace(/:/g, "%3A").replace(/,/g, "%2C");
  return `::warning file=${file},line=${line}::${data(`${rule.label}: ${rule.fix}`)}`;
}

function report({ deltas, increases, warnings, advice }, waived) {
  const failing = RULES.filter((rule) => deltas[rule.id] > 0 && !rule.warnOnly);
  // Like a failing rule, one that did not rise over the whole change is quiet.
  const warned = warnings.filter(({ rule }) => deltas[rule.id] > 0);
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
    lines.push("", warned.length ? "No failing rule went up." : "No rule went up.");
  }
  if (warned.length) {
    lines.push("", "### Warnings (non-blocking)", "");
    for (const { path, line, rule } of warned) {
      lines.push(`- \`${path}:${line}\`: ${rule.label}. ${rule.fix}`);
    }
  }
  if (advice.length) lines.push("", "### Test advice (non-blocking)", "", ...advice);
  const text = lines.join("\n");
  console.log(text);
  if (process.env.GITHUB_ACTIONS === "true") {
    for (const warning of warned) console.log(annotation(warning));
  }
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
    const { base, head } = resolveScope(argv);
    const waived = process.env.SLOP_WAIVER === "true";
    process.exitCode = report(
      compare(base, head, {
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
