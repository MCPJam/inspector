import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ciScope, dependencyClosure } from "./ci-scope.mjs";

const workspaces = [
  { dir: "sdk", name: "@mcpjam/sdk", deps: [] },
  { dir: "cli", name: "@mcpjam/cli", deps: ["@mcpjam/sdk"] },
  { dir: "design-system", name: "@mcpjam/design-system", deps: [] },
  { dir: "chat-ui", name: "@mcpjam/chat-ui", deps: ["@mcpjam/design-system"] },
  {
    dir: "mcpjam-inspector",
    name: "@mcpjam/inspector",
    deps: ["@mcpjam/sdk", "@mcpjam/chat-ui", "react"],
  },
  { dir: "slack-app", name: "@mcpjam/slack-app", deps: [] },
  { dir: "vitest", name: "@mcpjam/vitest", deps: ["@mcpjam/sdk"] },
];
// What each test file contains, for the tests that name a changed file.
const testFiles = {
  "mcpjam-inspector/server/openapi.test.ts": "docs/reference/openapi.json",
  "mcpjam-inspector/server/release.test.ts": "../.github/workflows/release.yml",
  "mcpjam-inspector/server/sandbox.test.ts": "/home/user/.claude/skills .mcpjam/mcp.json",
  "mcpjam-inspector/client/tab.test.tsx": "../skills/SkillsTab",
  "mcpjam-inspector/scripts/__tests__/digest.test.mjs": ".changeset/** .github/**",
  "sdk/tests/docs.test.ts": "docs/guide.mdx",
  "sdk/tests/__snapshots__/docs.test.ts.snap": "docs/guide.mdx",
  "cli/tests/import.test.ts": "../../skills/eval-import/SKILL.md",
  "cli/tests/bundle.test.ts": "../scripts/generate-skills-bundle.mjs",
  ".github/scripts/release.test.mjs": ".github/workflows/release.yml",
};
const filesNaming = (names) =>
  Object.keys(testFiles).filter((f) => names.some((n) => testFiles[f].includes(n)));
const pr = (files) =>
  ciScope({ isPullRequest: true, files, workspaces, filesNaming });
const full = {
  inspector: "full",
  inspector_tests: [],
  inspector_shards: 18,
  rest: "full",
  rest_tests: [],
  rest_lanes: ["rest", "cli", "sdk-1", "sdk-2", "sdk-3"],
  python: true,
  code: true,
  build: true,
};

test("Release and manual runs test everything", () => {
  assert.deepEqual(
    ciScope({ isPullRequest: false, files: ["docs/a.md"], workspaces }),
    full
  );
});

test("an empty diff tests everything rather than nothing", () => {
  assert.deepEqual(pr([]), full);
});

test("dependencies, the test workflows and files it cannot place test everything", () => {
  for (const file of [
    "package-lock.json",
    "package.json",
    ".github/workflows/test.yml",
    ".github/workflows/lint.yml",
    ".github/scripts/ci-scope.mjs",
    ".github/scripts/retry-worker-crash.mjs",
    "scripts/slop/rules.mjs",
    "a-new-folder/index.ts",
    "constructor/index.ts",
  ]) {
    assert.deepEqual(pr(["mcpjam-inspector/client/a.ts", file]), full, file);
  }
});

test("another workflow runs only the tests that name .github", () => {
  assert.deepEqual(pr([".github/workflows/release.yml"]), {
    inspector: "named",
    inspector_tests: ["mcpjam-inspector/server/release.test.ts"],
    inspector_shards: 1,
    rest: "named",
    rest_tests: [],
    rest_lanes: ["rest"],
    python: false,
    code: false,
    build: true,
  });
});

test("a skill runs the tests that name it and the ones that read its bundle", () => {
  assert.deepEqual(pr(["skills/eval-import/SKILL.md"]), {
    inspector: "skip",
    inspector_tests: [],
    inspector_shards: 0,
    rest: "named",
    rest_tests: ["cli/tests/import.test.ts", "cli/tests/bundle.test.ts"],
    rest_lanes: ["rest"],
    python: false,
    code: false,
    build: true,
  });
});

test("a folder whose name tests use for something else is matched with the path below it", () => {
  assert.equal(pr([".mcpjam/evals/suite.yaml"]).inspector, "skip");
  assert.equal(pr([".claude/settings.json"]).inspector, "skip");
});

test("root markdown runs no test that does not name it", () => {
  const scope = pr(["AGENTS.md"]);
  assert.equal(scope.inspector, "skip");
  assert.equal(scope.rest, "named");
  assert.equal(scope.build, true);
});

test("a repo file beside an Inspector change adds the tests that name it", () => {
  const scope = pr(["mcpjam-inspector/server/a.ts", ".github/workflows/release.yml", "docs/guide.mdx"]);
  assert.equal(scope.inspector, "changed");
  assert.equal(scope.inspector_shards, 18);
  assert.deepEqual(scope.inspector_tests, [
    "mcpjam-inspector/server/openapi.test.ts",
    "mcpjam-inspector/server/release.test.ts",
  ]);
  assert.equal(scope.rest, "checks");
  assert.deepEqual(scope.rest_tests, ["sdk/tests/docs.test.ts"]);
});

test("an Inspector-only change runs the Inspector tests it affects on every shard", () => {
  assert.deepEqual(pr(["mcpjam-inspector/client/src/a.tsx"]), {
    inspector: "changed",
    inspector_tests: [],
    inspector_shards: 18,
    rest: "checks",
    rest_tests: [],
    rest_lanes: ["rest", "cli"],
    python: false,
    code: true,
    build: true,
  });
});

test("the standalone CLI includes Inspector engine and shared source changes", () => {
  for (const file of ["server/eval-engine.ts", "shared/evals.ts"]) {
    assert.ok(pr([`mcpjam-inspector/${file}`]).rest_lanes.includes("cli"));
  }
});

test("a changeset beside an Inspector change adds nothing", () => {
  assert.deepEqual(
    pr(["mcpjam-inspector/server/a.ts", ".changeset/quiet-fox.md"]),
    pr(["mcpjam-inspector/server/a.ts"])
  );
});

test("Inspector config and test setup run the whole Inspector suite", () => {
  for (const file of [
    "mcpjam-inspector/package.json",
    "mcpjam-inspector/vitest.config.ts",
    "mcpjam-inspector/client/vitest.config.ts",
    "mcpjam-inspector/client/vitest.node.config.ts",
    "mcpjam-inspector/client/src/test/factories.ts",
  ]) {
    assert.equal(pr([file]).inspector, "full", file);
  }
});

test("a change to an Inspector dependency runs the Inspector tests it affects on every shard", () => {
  const scope = pr(["design-system/src/button.tsx"]);
  assert.equal(scope.inspector, "changed");
  assert.equal(scope.inspector_shards, 18);
  assert.equal(scope.rest, "full");
});

test("a workspace the Inspector does not use starts no Inspector shard", () => {
  const scope = pr(["slack-app/src/index.ts"]);
  assert.equal(scope.inspector, "skip");
  assert.equal(scope.inspector_shards, 0);
  assert.equal(scope.rest, "full");
});

test("an SDK change runs the Inspector tests it affects and every suite that uses the SDK", () => {
  const scope = pr(["sdk/src/index.ts", "mcpjam-inspector/server/a.ts"]);
  assert.equal(scope.inspector, "changed");
  assert.equal(scope.inspector_shards, 18);
  assert.equal(scope.rest, "full");
});

test("docs-only runs the docs-reading tests and skips build", () => {
  assert.deepEqual(pr(["docs/guide.mdx", "internal-docs/x.md"]), {
    inspector: "named",
    inspector_tests: ["mcpjam-inspector/server/openapi.test.ts"],
    inspector_shards: 1,
    rest: "named",
    rest_tests: ["sdk/tests/docs.test.ts"],
    rest_lanes: ["rest"],
    python: false,
    code: false,
    build: false,
  });
});

test("docs/style.css still runs the build's design check", () => {
  assert.equal(pr(["docs/style.css"]).build, true);
});

test("docs beside a workspace change keep the docs-reading Inspector tests on one shard", () => {
  const scope = pr(["slack-app/a.ts", "docs/a.md"]);
  assert.equal(scope.inspector, "named");
  assert.equal(scope.inspector_shards, 1);
  assert.equal(scope.rest, "full");
  assert.deepEqual(scope.rest_tests, []);
});

test("dependency closure is transitive and survives cycles", () => {
  const closure = dependencyClosure([
    ...workspaces,
    { dir: "a", name: "a", deps: ["b"] },
    { dir: "b", name: "b", deps: ["a"] },
  ]);
  assert.deepEqual(
    [...closure.get("mcpjam-inspector")].sort(),
    ["chat-ui", "design-system", "sdk"]
  );
  assert.deepEqual([...closure.get("a")], ["b"]);
});

test("the Python job runs when python/ or a workspace it depends on changes", () => {
  const withPython = [
    ...workspaces,
    { dir: "python", name: "@mcpjam/python", deps: ["@mcpjam/sdk"] },
  ];
  const scope = (files) =>
    ciScope({ isPullRequest: true, files, workspaces: withPython, filesNaming });
  assert.equal(scope(["python/src/mcpjam/_api.py"]).python, true);
  assert.equal(scope(["sdk/src/driver/server.ts"]).python, true);
  assert.equal(scope(["evaluators/src/index.ts"]).python, true);
  assert.equal(scope(["mcpjam-inspector/client/src/a.tsx"]).python, false);
  assert.equal(scope(["docs/a.md"]).python, false);
});

// The required checks only cover a shard or lane that test.yml starts.
test("test.yml starts every shard and lane the scope can ask for", () => {
  const workflow = readFileSync(
    new URL("../workflows/test.yml", import.meta.url),
    "utf8"
  );
  const { inspector_shards, rest_lanes } = pr([]);
  const own = [...workflow.matchAll(/^      SHARD: (\d+)$/gm)].map((m) => +m[1]);
  const more = JSON.parse(/^        shard: (\[.+\])$/m.exec(workflow)[1]);
  assert.deepEqual(
    [...own, ...more],
    Array.from({ length: inspector_shards }, (_, i) => i + 1)
  );
  const fallbacks = [...workflow.matchAll(/inspector_shards \|\| (\d+) /g)];
  assert.equal(fallbacks.length, own.length + 1);
  for (const [, n] of fallbacks) assert.equal(+n, inspector_shards);
  assert.ok(workflow.includes(`rest_lanes || '${JSON.stringify(rest_lanes)}'`));
  const sdk = rest_lanes.filter((l) => l.startsWith("sdk-"));
  assert.ok(workflow.includes(`--shard="\${LANE#sdk-}/${sdk.length}"`));
});
