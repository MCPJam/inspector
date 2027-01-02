/**
 * Which tests a pull request needs (test.yml and lint.yml's `scope` job).
 *
 * A PR runs the tests its diff can affect. Main Tests runs every test after
 * each merge and Release on the commit it ships (both call test.yml and
 * lint.yml), which catches whatever this narrower run misses. A PR runs in
 * full when it changes dependencies, the test setup or the test workflows, or
 * a file this cannot place. The browser and packaging jobs never run on a PR,
 * so they need no scope.
 *
 * A file outside the workspaces (docs, agent skills, other workflows, root
 * markdown) is not part of any package, so it can only break a test that
 * reads it from disk. Those tests name its folder, which is how they are
 * found ("named" below).
 *
 * Outputs, one per CI job family:
 *   inspector  full | changed | named | skip
 *              changed: Inspector files or a workspace it depends on (the
 *              SDK, say) moved, so Vitest runs the test files that import
 *              them (`--changed`). It follows an import into a dependency
 *              only where Inspector's Vitest configs alias it to source (most
 *              of the SDK, chat-ui, widget-react); a test that reaches one
 *              through its built `dist` is left to Main Tests. named: only
 *              the test files in `inspector_tests`.
 *   inspector_tests   the Inspector test files that name a changed file
 *                     outside the workspaces; `changed` runs them as well
 *   inspector_shards  18 | 1 | 0   how many Inspector Tests shards run
 *   rest       full | checks | named   the other workspaces' suites, only
 *                                the repo guards when Inspector files
 *                                changed, or neither. The last two also run
 *                                the test files in `rest_tests`
 *   rest_tests  as `inspector_tests`, for the other workspaces
 *   rest_lanes  the machines those suites are split across (JSON): only a
 *               full run needs more than `rest`
 *   python     true | false      the Python SDK job: python/ or what it
 *                                depends on (the SDK and evaluators) moved
 *   code       true | false      false when no workspace changed
 *   build      true | false      lint.yml's typecheck and build
 */

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const INSPECTOR = "mcpjam-inspector";
// Prose. A changeset is the release note a feature PR carries.
const DOC_DIRS = [".changeset/", "docs/", "internal-docs/", "notes/"];
// Folders no package is built from, and how much of a changed path to look for
// in the tests: the folder, or two parts of the path where tests use the
// folder's name for something else (a sandbox's `.claude/`). `scripts/` is not
// here: every suite runs its generators and guards.
const REPO_DIRS = {
  ".agents": 1,
  ".changeset": 1,
  ".claude": 2,
  ".devin": 1,
  ".github": 1,
  ".mcpjam": 2,
  ".release-plan": 1,
  actions: 2,
  "design-explorations": 1,
  docs: 1,
  examples: 1,
  "internal-docs": 1,
  notes: 2,
  ops: 1,
  "preview-router": 1,
  skills: 2,
};
// What the tests that read a folder through a script name instead of it.
const READ_THROUGH = { skills: ["generate-skills-bundle"] };
// The test workflows themselves, and the scripts that choose and run tests.
const CI_FULL_RUN = [
  /^\.github\/workflows\/(test|lint)\.yml$/,
  /^\.github\/scripts\/(ci-scope|retry-worker-crash)\.mjs$/,
];
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
// Docs files a build step checks: `npm run design:sync` writes this one.
const BUILD_CHECKED_DOCS = ["docs/style.css"];
// Inspector files that change how every test runs, not just what one tests.
const INSPECTOR_FULL_RUN = [
  /^mcpjam-inspector\/package\.json$/,
  /^mcpjam-inspector\/(?:client\/)?vitest[^/]*$/,
  /^mcpjam-inspector\/tsconfig[^/]*$/,
  /^mcpjam-inspector\/client\/src\/test\//,
  /^mcpjam-inspector\/server\/test\//,
];
// Inspector Tests shards. Any code change runs all of them: the slowest shard
// is what a PR waits for, and the free runner fits only two Vitest workers.
// test.yml lists the shards past the sixth by number, so change both together.
const ALL_SHARDS = 18;
// The package suites' lanes. test.yml runs each `sdk-N` as shard N of 3.
const ALL_LANES = ["rest", "cli", "sdk-1", "sdk-2", "sdk-3"];
const lanes = (rest) => (rest === "full" ? ALL_LANES : ["rest"]);

/** Every workspace each workspace depends on, directly or not. */
export function dependencyClosure(workspaces) {
  const byName = new Map(workspaces.map((w) => [w.name, w]));
  const memo = new Map();
  const visit = (dir, seen) => {
    if (memo.has(dir)) return memo.get(dir);
    const w = workspaces.find((x) => x.dir === dir);
    const out = new Set();
    for (const dep of w.deps) {
      const target = byName.get(dep);
      if (!target || seen.has(target.dir)) continue;
      out.add(target.dir);
      for (const d of visit(target.dir, new Set([...seen, target.dir]))) out.add(d);
    }
    memo.set(dir, out);
    return out;
  };
  return new Map(workspaces.map((w) => [w.dir, visit(w.dir, new Set([w.dir]))]));
}

/**
 * What a test that reads `file` would name, or null when a change to `file`
 * could affect any test.
 */
function namesOf(file) {
  if (CI_FULL_RUN.some((re) => re.test(file))) return null;
  const parts = file.split("/");
  if (parts.length === 1) return file.endsWith(".md") ? [file] : null;
  const depth = Object.hasOwn(REPO_DIRS, parts[0]) ? REPO_DIRS[parts[0]] : 0;
  if (!depth) return null;
  const name = depth === 1 ? `${parts[0]}/` : parts.slice(0, depth).join("/");
  return [name, ...(READ_THROUGH[parts[0]] ?? [])];
}

const FULL = {
  inspector: "full",
  inspector_tests: [],
  inspector_shards: ALL_SHARDS,
  rest: "full",
  rest_tests: [],
  rest_lanes: lanes("full"),
  python: true,
  code: true,
  build: true,
};

/**
 * @param {object} input
 * @param {boolean} input.isPullRequest  false for Release and manual runs
 * @param {string[]} input.files          paths the PR changes
 * @param {{dir: string, name: string, deps: string[]}[]} input.workspaces
 * @param {(names: string[]) => string[]} input.filesNaming  the repo's test
 *   files that contain any of these strings
 */
export function ciScope({ isPullRequest, files, workspaces, filesNaming }) {
  if (!isPullRequest || files.length === 0) return { ...FULL };

  const dirs = new Set(workspaces.map((w) => w.dir));
  const closure = dependencyClosure(workspaces);
  const changed = new Set();
  const names = new Set();
  let build = false;
  for (const file of files) {
    const top = file.split("/")[0];
    if (file.includes("/") && dirs.has(top)) {
      if (top === INSPECTOR && INSPECTOR_FULL_RUN.some((re) => re.test(file)))
        return { ...FULL };
      changed.add(top);
      continue;
    }
    const named = namesOf(file);
    if (!named) return { ...FULL };
    for (const name of named) names.add(name);
    // lint.yml's checks cover .github, the agent skills and DESIGN.md.
    if (!DOC_DIRS.some((d) => file.startsWith(d)) || BUILD_CHECKED_DOCS.includes(file))
      build = true;
  }

  const tests = names.size
    ? filesNaming([...names]).filter(
        (f) => TEST_FILE.test(f) && dirs.has(f.split("/")[0])
      )
    : [];
  const isInspectorTest = (f) => f.startsWith(`${INSPECTOR}/`);
  // Every shard already runs the Inspector's own script tests.
  const inspector_tests = tests.filter(
    (f) => isInspectorTest(f) && !f.startsWith(`${INSPECTOR}/scripts/`)
  );

  const affects = (dir) =>
    changed.has(dir) || [...changed].some((c) => closure.get(dir).has(c));
  const inspector = affects(INSPECTOR)
    ? "changed"
    : inspector_tests.length
      ? "named"
      : "skip";
  const rest = [...dirs].some((d) => d !== INSPECTOR && affects(d))
    ? "full"
    : changed.size
      ? "checks"
      : "named";
  return {
    inspector,
    inspector_tests,
    inspector_shards: { changed: ALL_SHARDS, named: 1, skip: 0 }[inspector],
    rest,
    rest_tests: rest === "full" ? [] : tests.filter((f) => !isInspectorTest(f)),
    // The CLI bundles Inspector source directly, outside the npm dependency graph.
    rest_lanes: rest === "checks" && changed.has(INSPECTOR) ? ["rest", "cli"] : lanes(rest),
    python: dirs.has("python") && affects("python"),
    code: changed.size > 0,
    build: build || changed.size > 0,
  };
}

function readWorkspaces(root) {
  const { workspaces } = JSON.parse(readFileSync(`${root}/package.json`, "utf8"));
  return workspaces.map((dir) => {
    const pkg = JSON.parse(readFileSync(`${root}/${dir}/package.json`, "utf8"));
    const deps = Object.keys({
      ...pkg.dependencies,
      ...pkg.devDependencies,
      ...pkg.peerDependencies,
      ...pkg.optionalDependencies,
    });
    return { dir, name: pkg.name, deps };
  });
}

/** Files matching `*.test.*` that contain any of `names`. */
function filesNaming(names) {
  const patterns = names.flatMap((name) => ["-e", name]);
  try {
    return execFileSync("git", ["grep", "-lF", ...patterns, "--", "*.test.*"], {
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);
  } catch (error) {
    if (error.status === 1) return []; // git grep: no match
    throw error;
  }
}

// CLI: writes `key=value` lines to $GITHUB_OUTPUT (or stdout). A pull
// request's checkout is the merge commit, whose first parent is the base, so
// `HEAD^1..HEAD` is exactly the PR's change. Any error exits non-zero, and the
// jobs treat a failed scope as "run everything".
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const isPullRequest = process.env.GITHUB_EVENT_NAME === "pull_request";
  const files = isPullRequest
    ? execFileSync("git", ["diff", "--name-only", "HEAD^1", "HEAD"], {
        encoding: "utf8",
      })
        .split("\n")
        .filter(Boolean)
    : [];
  const scope = ciScope({
    isPullRequest,
    files,
    workspaces: readWorkspaces("."),
    filesNaming,
  });
  // rest_lanes is a job matrix, so JSON; test.yml's shell splits the file lists.
  const lines = Object.entries(scope).map(([k, v]) => {
    if (!Array.isArray(v)) return `${k}=${v}`;
    return `${k}=${k === "rest_lanes" ? JSON.stringify(v) : v.join(" ")}`;
  });
  console.log(`${files.length} changed files\n${lines.join("\n")}`);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
}
