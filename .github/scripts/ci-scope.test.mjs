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
const pr = (files) => ciScope({ isPullRequest: true, files, workspaces });
const full = {
  inspector: "full",
  inspector_shards: 18,
  rest: "full",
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

test("root files, .github and non-workspace directories test everything", () => {
  for (const file of [
    "package-lock.json",
    ".github/workflows/test.yml",
    "scripts/slop/rules.mjs",
    "examples/foo/index.ts",
  ]) {
    assert.deepEqual(pr(["mcpjam-inspector/client/a.ts", file]), full, file);
  }
});

test("an Inspector-only change runs the Inspector tests it affects on every shard", () => {
  assert.deepEqual(pr(["mcpjam-inspector/client/src/a.tsx"]), {
    inspector: "changed",
    inspector_shards: 18,
    rest: "checks",
    rest_lanes: ["rest"],
    python: false,
    code: true,
    build: true,
  });
});

test("a changeset beside an Inspector change keeps the narrow run", () => {
  assert.equal(
    pr(["mcpjam-inspector/server/a.ts", ".changeset/quiet-fox.md"]).inspector,
    "changed"
  );
});

test("Inspector config and test setup run the whole Inspector suite", () => {
  for (const file of [
    "mcpjam-inspector/package.json",
    "mcpjam-inspector/vitest.config.ts",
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
    inspector: "docs",
    inspector_shards: 1,
    rest: "docs",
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
  assert.equal(scope.inspector, "docs");
  assert.equal(scope.inspector_shards, 1);
  assert.equal(scope.rest, "full");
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
    ciScope({ isPullRequest: true, files, workspaces: withPython });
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
