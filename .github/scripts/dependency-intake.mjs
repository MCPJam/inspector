/**
 * Dependency intake gate (dependency-intake.yml, STI-292).
 *
 * Dependabot reports known CVEs and nothing else, so a package whose
 * documented behaviour is dangerous (gray-matter running `---js` front matter
 * as code, STI-272) arrives with no review step. This lists the packages a PR
 * adds to any package.json and fails until the PR description has a
 * "Dependency intake:" block naming each of them and someone with write
 * access other than the author has approved the current head. A package counts
 * when no package.json on the base installs that name from the same source, so
 * Dependabot bumps pass on their own but repointing a name at other code
 * (an `npm:` alias, a git or tarball spec) doesn't.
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

/**
 * Names in `head` that no manifest in `bases` already installs from the same
 * source, sorted. Each manifest is `{ path, manifest }`.
 */
export function addedDependencies(bases, head) {
  const present = new Set(
    bases.flatMap(({ path, manifest }) =>
      entries(manifest).map((entry) => key(entry, path)),
    ),
  );
  const added = new Set(
    entries(head.manifest)
      .filter(
        (entry) => !present.has(key(entry, head.path)) && !isOwn(...entry),
      )
      .map(([name]) => name),
  );
  return [...added].sort();
}

// [name, spec] pairs from every dependency section and from `overrides`. An
// override that pins a registry version (or `$`-references a direct
// dependency) changes no package's source, so only the others are listed.
function entries(manifest) {
  const listed = SECTIONS.flatMap((s) => Object.entries(manifest[s] ?? {}));
  const walk = (overrides, parent) =>
    Object.entries(overrides ?? {}).flatMap(([selector, value]) => {
      const name = selector === "." ? parent : packageName(selector);
      if (value !== null && typeof value === "object") return walk(value, name);
      const pin =
        typeof value === "string" &&
        (value.startsWith("$") || source(value) === "registry");
      return name && !pin ? [[name, value]] : [];
    });
  return [...listed, ...walk(manifest.overrides, undefined)];
}

// `foo@^1` and `@scope/foo@1` select foo and @scope/foo.
function packageName(selector) {
  const at = selector.indexOf("@", 1);
  return at === -1 ? selector : selector.slice(0, at);
}

// A literal spec resolves relative to the package that declares it, so
// `file:./vendor/x.tgz` is a different archive in each directory.
const key = ([name, spec], path) => {
  const from = source(spec);
  if (from === `npm:${name}`) return `${name}\0registry`;
  if (!from.startsWith(LITERAL)) return `${name}\0${from}`;
  return `${name}\0${path.slice(0, path.lastIndexOf("/") + 1)}\0${from}`;
};

// A registry version or range such as `1.2.3`, `^1.2`, `>= 1 <2 || 3.x` or `*`.
// The script runs without installing packages, so this stands in for `semver`.
const COMPARATOR =
  "(?:(?:[~^]|[<>]=?|=)\\s*)?v?(?:\\d+|[xX*])(?:\\.(?:\\d+|[xX*])){0,2}(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?";
const COMPARATOR_SET = `${COMPARATOR}(?:\\s+(?:-\\s+)?${COMPARATOR})*`;
const RANGE = new RegExp(
  `^\\s*${COMPARATOR_SET}(?:\\s*\\|\\|\\s*${COMPARATOR_SET})*\\s*$`,
);
const DIST_TAG = /^[a-z][a-z0-9._-]*$/i;
const ARCHIVE = /\.(tgz|tar|tar\.gz)$/i;

// npm reads an empty spec as `*`.
const fromRegistry = (spec) =>
  spec.trim() === "" ||
  (!ARCHIVE.test(spec) && (RANGE.test(spec) || DIST_TAG.test(spec)));

/**
 * Where a spec installs code from: "registry" for a registry range or
 * dist-tag, "workspace" for a workspace link, `npm:<target>` for an alias to a
 * registry version of another package, and `literal:<spec>` for git, URL,
 * path and tarball specs, which can install anything. A bump keeps the
 * source, so Dependabot PRs pass; repointing a name at other code changes it.
 */
const LITERAL = "literal:";
function source(spec) {
  if (typeof spec !== "string") return `${LITERAL}${JSON.stringify(spec)}`;
  if (spec.startsWith("npm:")) {
    const target = spec.slice(4);
    const at = target.indexOf("@", 1);
    if (at === -1) return spec;
    return fromRegistry(target.slice(at + 1))
      ? `npm:${target.slice(0, at)}`
      : `${LITERAL}${spec}`;
  }
  if (spec.startsWith("workspace:")) return "workspace";
  return fromRegistry(spec) ? "registry" : `${LITERAL}${spec}`;
}

// An `npm:` alias installs its target, so `"@mcpjam/x": "npm:gray-matter@4"`
// is third-party code under our scope. Git, URL, path and tarball specs can
// install anything too, so under our scope only a registry range or dist-tag,
// a `workspace:` link, or an alias to another @mcpjam package counts as ours.
function isOwn(name, spec) {
  const from = source(spec);
  if (from.startsWith("npm:"))
    return /^@mcpjam\/[a-z0-9._-]+$/i.test(from.slice(4));
  return (
    name.startsWith(OWN_SCOPE) && (from === "registry" || from === "workspace")
  );
}

// A whole package name, optionally followed by `@version`: `react` is not named
// by `react-dom`, nor `ms` by `items`.
function names(text, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w.~/@-])${escaped}(?![\\w~/-]|\\.\\w)`).test(text);
}

/** Why the PR can't merge yet; empty when it can. */
export function problems({ added, body, approvers }) {
  if (added.length === 0) return [];
  const found = [];
  const text = body ?? "";
  const at = text.toLowerCase().indexOf(MARKER.toLowerCase());
  if (at === -1) {
    found.push(
      `The PR description has no "${MARKER}" block answering the intake checklist.`,
    );
  } else {
    const missing = added.filter((name) => !names(text.slice(at), name));
    if (missing.length > 0)
      found.push(`The "${MARKER}" block does not name ${missing.join(", ")}.`);
  }
  if (approvers.length === 0)
    found.push(
      "No one with write access other than the author has approved the current head commit.",
    );
  return found;
}

// Anyone can approve a public PR. A read-only org member is still MEMBER, so
// main() also checks the repository permission of whoever passes this filter.
const COLLABORATOR = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/** Collaborators other than the author whose latest decision approves the head. */
export function headApprovers({ reviews, author, headSha }) {
  // Reviews arrive oldest first; a later change request or dismissal replaces an approval.
  // A deleted account's review has a null user and can't be attributed, so it is skipped.
  const latest = new Map();
  for (const r of reviews) {
    if (r.user && r.state !== "COMMENTED" && r.state !== "PENDING")
      latest.set(r.user.login, r);
  }
  return [...latest.values()]
    .filter(
      (r) =>
        r.state === "APPROVED" &&
        r.commit_id === headSha &&
        r.user.login !== author &&
        r.user.type !== "Bot" &&
        COLLABORATOR.has(r.author_association),
    )
    .map((r) => r.user.login);
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

function gh(...args) {
  return JSON.parse(execFileSync("gh", ["api", ...args], { encoding: "utf8" }));
}

// `permission` is the base role: maintain reads as write, triage as read.
function canWrite(login) {
  const { permission } = gh(
    `repos/${process.env.GITHUB_REPOSITORY}/collaborators/${encodeURIComponent(login)}/permission`,
  );
  return permission === "admin" || permission === "write";
}

/** package.json paths in `git ls-tree -r -z --name-only` output. */
export function manifestPaths(output) {
  return output
    .split("\0")
    .filter(
      (path) => path === "package.json" || path.endsWith("/package.json"),
    );
}

function manifests(rev) {
  return manifestPaths(git(["ls-tree", "-r", "-z", "--name-only", rev])).map(
    (path) => ({ path, manifest: JSON.parse(git(["show", `${rev}:${path}`])) }),
  );
}

/**
 * Added names per package.json at HEAD, against every package.json at HEAD^1
 * (the base), so a package another workspace already uses isn't new.
 */
function scan() {
  const bases = manifests("HEAD^1");
  return manifests("HEAD").flatMap((head) =>
    addedDependencies(bases, head).map((name) => ({ name, path: head.path })),
  );
}

function main() {
  const entries = scan();
  const added = [...new Set(entries.map((e) => e.name))].sort();
  appendFileSync(process.env.GITHUB_OUTPUT, `count=${added.length}\n`);
  if (added.length === 0) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, "No new dependencies.\n");
    return;
  }

  const reviews = gh(
    "--paginate",
    "--slurp",
    `repos/${process.env.GITHUB_REPOSITORY}/pulls/${process.env.PR_NUMBER}/reviews?per_page=100`,
  ).flat();
  const found = problems({
    added,
    body: process.env.PR_BODY,
    approvers: headApprovers({
      reviews,
      author: process.env.PR_AUTHOR,
      headSha: process.env.PR_HEAD_SHA,
    }).filter(canWrite),
  });

  const lines = [
    "### New dependencies",
    "",
    ...entries.map((e) => `- \`${e.name}\` in \`${e.path}\``),
    "",
    `Answer the intake checklist (${CHECKLIST_URL}) in a "${MARKER}" block in the PR description, naming each package, and get an approval from someone with write access other than the author.`,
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
