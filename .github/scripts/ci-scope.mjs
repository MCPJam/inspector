/**
 * Which tests a pull request needs (test.yml and lint.yml's `scope` job).
 *
 * A PR runs the tests its diff can affect. Main Tests runs every test after
 * each merge and Release on the commit it ships (both call test.yml and
 * lint.yml), which catches whatever this narrower run misses. Anything this
 * cannot place runs in full. The browser and packaging jobs never run on a
 * PR, so they need no scope.
 *
 * Outputs, one per CI job family:
 *   inspector  full | changed | docs | skip
 *              changed: Inspector files or a workspace it depends on (the
 *              SDK, say) moved, so Vitest runs the test files that import
 *              them (`--changed`). It follows an import into a dependency
 *              only where Inspector's Vitest configs alias it to source (most
 *              of the SDK, chat-ui, widget-react); a test that reaches one
 *              through its built `dist` is left to Main Tests. docs: only
 *              docs moved, so it runs the test files that mention `docs/`.
 *   inspector_shards  18 | 1 | 0   how many Inspector Tests shards run
 *   rest       full | checks | docs    the other workspaces' suites, only
 *                                the repo guards when nothing else changed,
 *                                or only their tests that mention docs/
 *                                when nothing but docs changed
 *   rest_lanes  the machines those suites are split across (JSON): only a
 *               full run needs more than `rest`
 *   python     true | false      the Python SDK job: python/ or what it
 *                                depends on (the SDK and evaluators) moved
 *   code       true | false      false when every file is documentation
 *   build      true | false      lint.yml's typecheck and build
 */

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const INSPECTOR = "mcpjam-inspector";
// Prose no test runs. A changeset is the release note a feature PR carries.
const DOC_DIRS = [".changeset/", "docs/", "internal-docs/", "notes/"];
// Docs files a build step checks: `npm run design:sync` writes this one.
const BUILD_CHECKED_DOCS = ["docs/style.css"];
// Inspector files that change how every test runs, not just what one tests.
const INSPECTOR_FULL_RUN = [
  /^mcpjam-inspector\/package\.json$/,
  /^mcpjam-inspector\/vitest[^/]*$/,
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

const FULL = {
  inspector: "full",
  inspector_shards: ALL_SHARDS,
  rest: "full",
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
 */
export function ciScope({ isPullRequest, files, workspaces }) {
  if (!isPullRequest || files.length === 0) return { ...FULL };

  const dirs = new Set(workspaces.map((w) => w.dir));
  const closure = dependencyClosure(workspaces);
  const changed = new Set();
  let docs = false;
  let buildCheckedDocs = false;
  for (const file of files) {
    if (DOC_DIRS.some((d) => file.startsWith(d))) {
      docs = true;
      if (BUILD_CHECKED_DOCS.includes(file)) buildCheckedDocs = true;
      continue;
    }
    const top = file.split("/")[0];
    // Root files, .github, scripts and any directory that is not a workspace
    // can affect anything.
    if (!file.includes("/") || !dirs.has(top)) return { ...FULL };
    if (top === INSPECTOR && INSPECTOR_FULL_RUN.some((re) => re.test(file)))
      return { ...FULL };
    changed.add(top);
  }

  if (changed.size === 0) {
    // Documentation only. Tests read some docs files (the OpenAPI spec, the
    // docs nav), so the test files that mention docs/ still run.
    return {
      inspector: "docs",
      inspector_shards: 1,
      rest: "docs",
      rest_lanes: lanes("docs"),
      python: false,
      code: false,
      build: buildCheckedDocs,
    };
  }

  const affects = (dir) =>
    changed.has(dir) || [...changed].some((c) => closure.get(dir).has(c));
  const inspectorDepsChanged = [...changed].some((c) =>
    closure.get(INSPECTOR).has(c)
  );
  const inspector =
    inspectorDepsChanged || changed.has(INSPECTOR)
      ? "changed"
      : docs
        ? "docs"
        : "skip";
  const inspector_shards = { changed: ALL_SHARDS, docs: 1, skip: 0 }[inspector];
  const rest = [...dirs].some((d) => d !== INSPECTOR && affects(d))
    ? "full"
    : "checks";
  return {
    inspector,
    inspector_shards,
    rest,
    rest_lanes: lanes(rest),
    python: dirs.has("python") && affects("python"),
    code: true,
    build: true,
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
  const scope = ciScope({ isPullRequest, files, workspaces: readWorkspaces(".") });
  const lines = Object.entries(scope).map(
    ([k, v]) => `${k}=${Array.isArray(v) ? JSON.stringify(v) : v}`
  );
  console.log(`${files.length} changed files\n${lines.join("\n")}`);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
}
