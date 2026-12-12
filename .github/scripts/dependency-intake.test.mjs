import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addedDependencies,
  headApprovers,
  manifestPaths,
  problems,
} from "./dependency-intake.mjs";

const HEAD = "h".repeat(40);
const at = (manifest, path = "package.json") => ({ path, manifest });
// `head` against `bases`, all at the repository root.
const added = (bases, head) =>
  addedDependencies(
    bases.map((m) => at(m)),
    at(head),
  );
const review = (
  login,
  state,
  commit_id = HEAD,
  type = "User",
  author_association = "MEMBER",
) => ({
  user: { login, type },
  state,
  commit_id,
  author_association,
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
  assert.deepEqual(added([base], head), ["gray-matter", "react"]);
});

test("our own @mcpjam packages are not intake", () => {
  assert.deepEqual(
    added([], {
      dependencies: { "@mcpjam/sdk": "*", ms: "^2.0.0" },
    }),
    ["ms"],
  );
});

test("nothing added means nothing to check", () => {
  assert.deepEqual(problems({ added: [], body: "", approvers: [] }), []);
});

test("an added package needs the block, every name in it, and an approval of the head", () => {
  assert.deepEqual(
    problems({
      added: ["ms"],
      body: "Adds a parser",
      approvers: [],
    }),
    [
      'The PR description has no "Dependency intake:" block answering the intake checklist.',
      "No one with write access other than the author has approved the current head commit.",
    ],
  );
  assert.deepEqual(
    problems({
      added: ["ms", "yaml"],
      body: "dependency intake: `ms@2.1.3`. 1 needed.",
      approvers: [],
    })[0],
    'The "Dependency intake:" block does not name yaml.',
  );
});

test("only a collaborator's non-author, non-bot approval of the current head that was not later withdrawn counts", () => {
  const approves = (reviews) =>
    headApprovers({ reviews, author: "a", headSha: HEAD }).length > 0;
  assert.equal(approves([review("b", "APPROVED")]), true);
  assert.equal(
    approves([review("b", "APPROVED"), review("b", "COMMENTED")]),
    true,
  );
  assert.equal(approves([review("a", "APPROVED")]), false);
  assert.equal(
    approves([review("github-actions[bot]", "APPROVED", HEAD, "Bot")]),
    false,
  );
  assert.equal(approves([review("b", "APPROVED", "o".repeat(40))]), false);
  assert.equal(
    approves([review("b", "APPROVED"), review("b", "CHANGES_REQUESTED")]),
    false,
  );
  assert.equal(
    approves([review("b", "APPROVED"), review("b", "DISMISSED")]),
    false,
  );
  for (const association of ["OWNER", "MEMBER", "COLLABORATOR"])
    assert.equal(
      approves([review("b", "APPROVED", HEAD, "User", association)]),
      true,
    );
  for (const association of ["NONE", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR"])
    assert.equal(
      approves([review("b", "APPROVED", HEAD, "User", association)]),
      false,
    );
});

test("an approval only counts once its reviewer is confirmed to have write access", () => {
  const body = "Dependency intake: `ms@2.1.3`.";
  assert.equal(problems({ added: ["ms"], body, approvers: ["b"] }).length, 0);
  assert.deepEqual(problems({ added: ["ms"], body, approvers: [] }), [
    "No one with write access other than the author has approved the current head commit.",
  ]);
});

test("an @mcpjam name aliased to a third-party package is intake", () => {
  assert.deepEqual(
    added([], {
      dependencies: {
        "@mcpjam/parser": "npm:gray-matter@4.0.3",
        "@mcpjam/sdk-alias": "npm:@mcpjam/sdk@1.0.0",
      },
    }),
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
    added([], {
      dependencies: { ...deps(intake, "x"), ...deps(own, "o") },
    }),
    Object.keys(deps(intake, "x")).sort(),
  );
});

test("the block must name each package whole, not inside a longer word", () => {
  const missing = (added, body) => problems({ added, body, approvers: [] })[0];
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
    "No one with write access other than the author has approved the current head commit.",
  );
});

test("a review from a deleted account neither throws nor approves", () => {
  const ghost = { user: null, state: "APPROVED", commit_id: HEAD };
  const approvers = (reviews) =>
    headApprovers({ reviews, author: "a", headSha: HEAD });
  assert.deepEqual(approvers([ghost]), []);
  assert.deepEqual(approvers([ghost, review("b", "APPROVED")]), ["b"]);
});

test("an existing name repointed at other code is intake; a bump is not", () => {
  const base = {
    dependencies: {
      yaml: "^2.0.0",
      zod: "^3.0.0",
      ms: "^2.0.0",
      lodash: "npm:lodash-es@4",
      chalk: "github:chalk/chalk#v4",
    },
  };
  const head = {
    dependencies: {
      yaml: "npm:gray-matter@4.0.3",
      zod: "github:someone/zod",
      ms: "npm:ms@2.1.3",
      lodash: "npm:lodash-es@^4.17.21",
      chalk: "github:chalk/chalk#v5",
    },
  };
  assert.deepEqual(added([base], head), ["chalk", "yaml", "zod"]);
});

test("an override that changes a package's source is intake; a version pin is not", () => {
  const base = { dependencies: { yaml: "^2.0.0", ms: "^2.0.0" } };
  const head = {
    dependencies: { yaml: "^2.0.0", ms: "^2.0.0" },
    overrides: {
      yaml: "npm:gray-matter@4.0.3",
      "debug@4": "4.3.7",
      ms: "$ms",
      foo: { ".": "1.0.0", "left-pad": "github:someone/left-pad" },
      "@scope/bar@^1": "file:../bar",
    },
  };
  assert.deepEqual(added([base], head), ["@scope/bar", "left-pad", "yaml"]);
});

test("a package any base manifest already installs is not new in another one", () => {
  const bases = [
    { dependencies: { react: "^19.0.0" } },
    { devDependencies: { vite: "^7.0.0", zod: "^3.0.0" } },
  ];
  const head = {
    dependencies: { react: "^19.1.0", zod: "npm:zod-fork@3", ms: "^2.0.0" },
    devDependencies: { vite: "^7.1.0" },
  };
  assert.deepEqual(added(bases, head), ["ms", "zod"]);
});

test("an empty spec is the registry range `*`", () => {
  assert.deepEqual(
    added([{ dependencies: { ms: "*" } }], { dependencies: { ms: "" } }),
    [],
  );
});

test("a literal spec only matches the same spec in the same directory", () => {
  const vendored = { dependencies: { parser: "file:./vendor/parser.tgz" } };
  const git = { dependencies: { chalk: "github:chalk/chalk#v5" } };
  assert.deepEqual(
    addedDependencies([at(vendored)], at(vendored, "labeler/package.json")),
    ["parser"],
  );
  assert.deepEqual(addedDependencies([at(vendored)], at(vendored)), []);
  assert.deepEqual(
    addedDependencies([at(git, "a/package.json")], at(git, "a/package.json")),
    [],
  );
});

test("manifests are read from NUL-separated ls-tree output", () => {
  assert.deepEqual(
    manifestPaths(
      [
        "package.json",
        "packages/café/package.json",
        "notes.json",
        "src/not-package.json",
        "",
      ].join("\0"),
    ),
    ["package.json", "packages/café/package.json"],
  );
  assert.deepEqual(manifestPaths(""), []);
});
