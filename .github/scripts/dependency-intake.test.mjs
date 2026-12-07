import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addedDependencies,
  manifestChanges,
  problems,
} from "./dependency-intake.mjs";

const HEAD = "h".repeat(40);
const review = (login, state, commit_id = HEAD, type = "User") => ({
  user: { login, type },
  state,
  commit_id,
});

test("a new name in any section counts; a bump or a move between sections does not", () => {
  const base = {
    dependencies: { zod: "^3.0.0" },
    devDependencies: { vitest: "^2.0.0" },
  };
  const head = {
    dependencies: { zod: "^4.0.0", "gray-matter": "^4.0.3", vitest: "^2.0.0" },
    peerDependencies: { react: "^19.0.0" },
  };
  assert.deepEqual(addedDependencies(base, head), ["gray-matter", "react"]);
});

test("our own @mcpjam packages are not intake", () => {
  assert.deepEqual(
    addedDependencies(
      {},
      { dependencies: { "@mcpjam/sdk": "*", ms: "^2.0.0" } },
    ),
    ["ms"],
  );
});

test("nothing added means nothing to check", () => {
  assert.deepEqual(
    problems({ added: [], body: "", author: "a", headSha: HEAD, reviews: [] }),
    [],
  );
});

test("an added package needs the block, every name in it, and an approval of the head", () => {
  assert.deepEqual(
    problems({
      added: ["ms"],
      body: "Adds a parser",
      author: "a",
      headSha: HEAD,
      reviews: [],
    }),
    [
      'The PR description has no "Dependency intake:" block answering the intake checklist.',
      "No one other than the author has approved the current head commit.",
    ],
  );
  assert.deepEqual(
    problems({
      added: ["ms", "yaml"],
      body: "dependency intake: `ms@2.1.3`. 1 needed.",
      author: "a",
      headSha: HEAD,
      reviews: [],
    })[0],
    'The "Dependency intake:" block does not name yaml.',
  );
});

test("only a non-author, non-bot approval of the current head that was not later withdrawn passes", () => {
  const base = {
    added: ["ms"],
    body: "Dependency intake: `ms@2.1.3`.",
    author: "a",
    headSha: HEAD,
  };
  const pass = (reviews) => problems({ ...base, reviews }).length === 0;
  assert.equal(pass([review("b", "APPROVED")]), true);
  assert.equal(pass([review("b", "APPROVED"), review("b", "COMMENTED")]), true);
  assert.equal(pass([review("a", "APPROVED")]), false);
  assert.equal(
    pass([review("github-actions[bot]", "APPROVED", HEAD, "Bot")]),
    false,
  );
  assert.equal(pass([review("b", "APPROVED", "o".repeat(40))]), false);
  assert.equal(
    pass([review("b", "APPROVED"), review("b", "CHANGES_REQUESTED")]),
    false,
  );
  assert.equal(
    pass([review("b", "APPROVED"), review("b", "DISMISSED")]),
    false,
  );
});

test("an @mcpjam name aliased to a third-party package is intake", () => {
  assert.deepEqual(
    addedDependencies(
      {},
      {
        dependencies: {
          "@mcpjam/parser": "npm:gray-matter@4.0.3",
          "@mcpjam/sdk-alias": "npm:@mcpjam/sdk@1.0.0",
        },
      },
    ),
    ["@mcpjam/parser"],
  );
});

test("an @mcpjam name is ours only with a registry range, dist-tag, workspace link or @mcpjam alias", () => {
  const intake = [
    "github:someone/pkg",
    "someone/pkg",
    "git+https://example.com/pkg.git",
    "https://example.com/pkg.tgz",
    "file:../pkg",
    "link:../pkg",
    "foo.tgz",
    "pkg.tar.gz",
    "..\\pkg",
    "~/x",
    "npm:@mcpjam/sdk@file:../sdk",
    "1.2.3-beta.tgz",
    "npm:@mcpjam/sdk@1.2.3-beta.tgz",
  ];
  const own = [
    "workspace:*",
    "latest",
    "*",
    "1.2.3",
    "^1.2.3 || 2.x",
    ">=1.0.0-beta.1 <2",
    "1.0.0 - 2.0.0",
    ">= 1.0.0 < 2.0.0",
    "npm:@mcpjam/sdk",
    "npm:@mcpjam/sdk@^10.2.0",
    "npm:@mcpjam/sdk@>= 1.0.0 < 2.0.0",
  ];
  const deps = (specs, prefix) =>
    Object.fromEntries(specs.map((spec, i) => [`@mcpjam/${prefix}${i}`, spec]));
  assert.deepEqual(
    addedDependencies(
      {},
      { dependencies: { ...deps(intake, "x"), ...deps(own, "o") } },
    ),
    Object.keys(deps(intake, "x")).sort(),
  );
});

test("the block must name each package whole, not inside a longer word", () => {
  const missing = (added, body) =>
    problems({ added, body, author: "a", headSha: HEAD, reviews: [] })[0];
  assert.equal(
    missing(["react", "react-dom"], "Dependency intake: `react-dom@19`."),
    'The "Dependency intake:" block does not name react.',
  );
  assert.equal(
    missing(["ms"], "Dependency intake: reviewed all items."),
    'The "Dependency intake:" block does not name ms.',
  );
  assert.equal(
    missing(["ms", "react"], "Dependency intake: ms@2.1.3 and react."),
    "No one other than the author has approved the current head commit.",
  );
});

test("a review from a deleted account neither throws nor approves", () => {
  const base = {
    added: ["ms"],
    body: "Dependency intake: `ms@2.1.3`.",
    author: "a",
    headSha: HEAD,
  };
  const ghost = { user: null, state: "APPROVED", commit_id: HEAD };
  assert.equal(problems({ ...base, reviews: [ghost] }).length, 1);
  assert.equal(
    problems({ ...base, reviews: [ghost, review("b", "APPROVED")] }).length,
    0,
  );
});

test("manifests are read from NUL-separated output, renames from their old path", () => {
  assert.deepEqual(
    manifestChanges(
      [
        "M",
        "packages/café/package.json",
        "R100",
        "old/package.json",
        "new/package.json",
        "R090",
        "notes.json",
        "pkg/package.json",
        "A",
        "added/package.json",
        "D",
        "gone/package.json",
        "M",
        "src/index.ts",
        "",
      ].join("\0"),
    ),
    [
      {
        status: "M",
        from: "packages/café/package.json",
        path: "packages/café/package.json",
      },
      { status: "R100", from: "old/package.json", path: "new/package.json" },
      { status: "A", from: "notes.json", path: "pkg/package.json" },
      { status: "A", from: "added/package.json", path: "added/package.json" },
    ],
  );
  assert.deepEqual(manifestChanges(""), []);
});
