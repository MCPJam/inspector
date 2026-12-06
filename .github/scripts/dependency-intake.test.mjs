import { test } from "node:test";
import assert from "node:assert/strict";
import { addedDependencies, problems } from "./dependency-intake.mjs";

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
