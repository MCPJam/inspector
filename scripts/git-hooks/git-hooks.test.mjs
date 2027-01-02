import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { FILE_BUDGET } from "../slop/hook.mjs";
import { HOOKS_PATH, decide, isCI, main } from "./install.mjs";

const SCRIPTS = dirname(dirname(fileURLToPath(import.meta.url)));

// Scripts copied into a temp repo resolve `typescript` from there, and it
// has no node_modules. Child processes find the package these tests load.
process.env.NODE_PATH = dirname(
  dirname(createRequire(import.meta.url).resolve("typescript/package.json")),
);

/** A repo with the real slop scripts and hooks, and an origin/main ref. */
function makeRepo() {
  const repo = mkdtempSync(join(tmpdir(), "git-hooks-"));
  const git = (...args) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  cpSync(join(SCRIPTS, "slop"), join(repo, "scripts/slop"), {
    recursive: true,
  });
  cpSync(join(SCRIPTS, "git-hooks"), join(repo, "scripts/git-hooks"), {
    recursive: true,
  });
  mkdirSync(join(repo, "sdk/src"), { recursive: true });
  writeFileSync(join(repo, "sdk/src/a.ts"), "export const a = 1;\n");
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return { repo, git };
}

/** `git commit`, returning its exit code and stderr. CI is unset for hooks. */
function commit(repo, ...args) {
  const env = { ...process.env };
  delete env.CI;
  delete env.GITHUB_ACTIONS;
  const result = spawnSync("git", ["commit", "-qm", "change", ...args], {
    cwd: repo,
    encoding: "utf8",
    env,
  });
  return { code: result.status, stderr: result.stderr };
}

/** Runs pre-push as `git push` would for a new branch at `sha`. */
function push(repo, sha) {
  const env = { ...process.env };
  delete env.CI;
  return spawnSync(join(repo, "scripts/git-hooks/pre-push"), [], {
    cwd: repo,
    encoding: "utf8",
    env,
    input: `refs/heads/topic ${sha} refs/heads/topic ${"0".repeat(40)}\n`,
  });
}

describe("installer", () => {
  const { repo, git } = makeRepo();
  after(() => rmSync(repo, { recursive: true, force: true }));

  it("skips CI and non-git directories", () => {
    assert.equal(decide(repo, { CI: "true" }), "skip: CI");
    const plain = mkdtempSync(join(tmpdir(), "not-git-"));
    assert.equal(decide(plain, {}), "skip: not a git checkout");
    rmSync(plain, { recursive: true });
  });

  it("reads CI=false and CI=0 as not CI", () => {
    assert.equal(isCI({ CI: "true" }), true);
    assert.equal(isCI({ CI: "1" }), true);
    assert.equal(isCI({ CI: "false" }), false);
    assert.equal(isCI({ CI: "0" }), false);
    assert.equal(isCI({}), false);
    assert.equal(decide(repo, { CI: "false" }), "install");
  });

  it("installs once, and leaves an existing hooksPath alone", () => {
    assert.equal(decide(repo, {}), "install");
    main(repo, {});
    assert.equal(git("config", "--get", "core.hooksPath").trim(), HOOKS_PATH);
    assert.equal(decide(repo, {}), "skip: already installed");
    git("config", "core.hooksPath", ".husky");
    assert.match(decide(repo, {}), /already \.husky/);
    git("config", "core.hooksPath", HOOKS_PATH);
  });

  it("leaves a repo with its own .git/hooks alone", () => {
    const other = makeRepo();
    writeFileSync(join(other.repo, ".git/hooks/pre-commit"), "#!/bin/sh\n");
    assert.match(decide(other.repo, {}), /already has pre-commit/);
    rmSync(other.repo, { recursive: true, force: true });
  });
});

describe("pre-commit", () => {
  const { repo, git } = makeRepo();
  after(() => rmSync(repo, { recursive: true, force: true }));
  main(repo, {});

  it("blocks a staged type escape, and --no-verify skips it", () => {
    writeFileSync(join(repo, "sdk/src/a.ts"), "export const a = b as any;\n");
    git("add", "sdk/src/a.ts");
    const blocked = commit(repo);
    assert.equal(blocked.code, 1);
    assert.match(blocked.stderr, /`as any` casts \| \*\*\+1\*\*/);
    assert.equal(commit(repo, "--no-verify").code, 0);
  });

  it("blocks scratch notes and new root files", () => {
    writeFileSync(join(repo, "NOTES-item-9.md"), "notes\n");
    git("add", "NOTES-item-9.md");
    const blocked = commit(repo);
    assert.equal(blocked.code, 1);
    assert.match(blocked.stderr, /scratch notes/);
    git("rm", "-q", "--cached", "NOTES-item-9.md");
    rmSync(join(repo, "NOTES-item-9.md"));
  });

  it("still runs the other check when one script is missing", () => {
    git("mv", "scripts/slop/repo-hygiene.mjs", "scripts/slop/repo-hygiene.off");
    git("commit", "-qm", "drop hygiene", "--no-verify");
    writeFileSync(join(repo, "sdk/src/q.ts"), "export const q = r as any;\n");
    git("add", "sdk/src/q.ts");
    const blocked = commit(repo);
    assert.equal(blocked.code, 1);
    assert.match(blocked.stderr, /`as any` casts/);
    git("rm", "-q", "--cached", "sdk/src/q.ts");
    rmSync(join(repo, "sdk/src/q.ts"));
    writeFileSync(join(repo, "sdk/src/clean.ts"), "export const ok = 1;\n");
    git("add", "sdk/src/clean.ts");
    assert.equal(commit(repo).code, 0);
    git("mv", "scripts/slop/repo-hygiene.off", "scripts/slop/repo-hygiene.mjs");
    git("commit", "-qm", "restore hygiene", "--no-verify");
  });

  it("checks only what is staged, not untracked or unstaged work", () => {
    writeFileSync(join(repo, "sdk/src/wip.ts"), "p.catch(() => {});\n");
    writeFileSync(join(repo, "sdk/src/b.ts"), "export const b = 2;\n");
    git("add", "sdk/src/b.ts");
    writeFileSync(join(repo, "sdk/src/b.ts"), "export const b = c as any;\n");
    assert.equal(commit(repo).code, 0);
  });
});

describe("pre-commit during a merge", () => {
  const { repo, git } = makeRepo();
  after(() => rmSync(repo, { recursive: true, force: true }));
  main(repo, {});
  const write = (path, lines) =>
    writeFileSync(join(repo, path), "export const x = 1;\n".repeat(lines));

  write("sdk/src/big.ts", FILE_BUDGET - 10);
  write("sdk/src/mine.ts", FILE_BUDGET - 10);
  git("add", ".");
  git("commit", "-qm", "near the budget", "--no-verify");
  git("branch", "topic");
  // Main pushes big.ts over the budget and adds a cast, as two PRs that each
  // passed CI, or one under a waiver, can.
  write("sdk/src/big.ts", FILE_BUDGET + 10);
  writeFileSync(join(repo, "sdk/src/a.ts"), "export const a = b as any;\n");
  git("commit", "-qam", "main grows", "--no-verify");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-q", "topic");

  it("judges a merge of main by the branch's change, not main's", () => {
    git("merge", "-q", "--no-ff", "--no-commit", "origin/main");
    write("sdk/src/mine.ts", FILE_BUDGET + 10);
    git("add", "sdk/src/mine.ts");
    const blocked = commit(repo);
    assert.equal(blocked.code, 1);
    assert.match(blocked.stderr, /sdk\/src\/mine\.ts: \d+ -> \d+ lines/);
    assert.doesNotMatch(blocked.stderr, /big\.ts|as any/);
    git("checkout", "-q", "HEAD", "--", "sdk/src/mine.ts");
    assert.equal(commit(repo).code, 0);
  });

  it("still fails the branch's own budget violation after the merge", () => {
    write("sdk/src/mine.ts", FILE_BUDGET + 10);
    git("add", "sdk/src/mine.ts");
    const blocked = commit(repo);
    assert.equal(blocked.code, 1);
    assert.match(blocked.stderr, /sdk\/src\/mine\.ts: \d+ -> \d+ lines/);
  });
});

describe("pre-push", () => {
  const { repo, git } = makeRepo();
  after(() => rmSync(repo, { recursive: true, force: true }));

  it("blocks a branch that adds slop since origin/main", () => {
    writeFileSync(join(repo, "sdk/src/a.ts"), "p.catch(() => {});\n");
    git("commit", "-qam", "swallow", "--no-verify");
    const result = push(repo, git("rev-parse", "HEAD").trim());
    assert.equal(result.status, 1);
    assert.match(result.stderr, /refs\/heads\/topic/);
  });

  it("passes a clean branch and ignores branch deletions", () => {
    git("reset", "-q", "--hard", "origin/main");
    writeFileSync(join(repo, "sdk/src/c.ts"), "export const c = 3;\n");
    git("add", ".");
    git("commit", "-qm", "clean", "--no-verify");
    assert.equal(push(repo, git("rev-parse", "HEAD").trim()).status, 0);
    assert.equal(push(repo, "0".repeat(40)).status, 0);
  });
});

describe("merging main while origin/main lags behind it", () => {
  const { repo, git } = makeRepo();
  after(() => rmSync(repo, { recursive: true, force: true }));
  main(repo, {});
  const write = (path, lines, extra = "") =>
    writeFileSync(
      join(repo, path),
      "export const x = 1;\n".repeat(lines) + extra,
    );
  const head = () => git("rev-parse", "HEAD").trim();

  // origin/main stays here, as in a fork whose main never moves.
  write("sdk/src/big.ts", FILE_BUDGET - 10);
  write("sdk/src/mine.ts", FILE_BUDGET - 10);
  git("add", ".");
  git("commit", "-qm", "near the budget", "--no-verify");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("branch", "topic");
  // Upstream main moves on: big.ts crosses the budget, huge.ts arrives
  // already past it, and a.ts gains a cast.
  git("checkout", "-q", "-b", "upstream");
  write("sdk/src/big.ts", FILE_BUDGET + 10);
  write("sdk/src/huge.ts", FILE_BUDGET + 50);
  writeFileSync(join(repo, "sdk/src/a.ts"), "export const a = b as any;\n");
  git("add", ".");
  git("commit", "-qm", "main grows", "--no-verify");
  git("checkout", "-q", "topic");
  writeFileSync(join(repo, "sdk/src/c.ts"), "export const c = 3;\n");
  git("add", ".");
  git("commit", "-qm", "topic work", "--no-verify");
  const work = head();
  // Each test starts from the topic work on its own branch, so any one of
  // them can run alone under --test-name-pattern.
  const startFromWork = (branch) => {
    git("reset", "-q", "--hard");
    git("checkout", "-q", "-B", branch, work);
  };
  const startMerge = () => {
    startFromWork("merging");
    git("merge", "-q", "--no-ff", "--no-commit", "upstream");
  };
  // Committed as GitHub's "Update branch" commits it. A merge git commits
  // itself skips pre-commit, so pushing it checks pre-push alone.
  const updateBranchMerge = (branch) => {
    startFromWork(branch);
    execFileSync(
      "git",
      [
        "merge",
        "-q",
        "--no-ff",
        "-m",
        `Merge branch 'main' into ${branch}`,
        "upstream",
      ],
      {
        cwd: repo,
        env: {
          ...process.env,
          GIT_COMMITTER_NAME: "GitHub",
          GIT_COMMITTER_EMAIL: "noreply@github.com",
        },
      },
    );
  };

  it("charges the merge for what it adds beyond both parents", () => {
    startMerge();
    write("sdk/src/mine.ts", FILE_BUDGET + 10, "export const y = z as any;\n");
    git("add", "sdk/src/mine.ts");
    const blocked = commit(repo);
    assert.equal(blocked.code, 1);
    assert.match(blocked.stderr, /sdk\/src\/mine\.ts`: as-any \+1/);
    assert.match(blocked.stderr, /sdk\/src\/mine\.ts: \d+ -> \d+ lines/);
    assert.doesNotMatch(blocked.stderr, /big\.ts|huge\.ts|a\.ts/);
  });

  it("passes a merge that only brings in main's change", () => {
    startMerge();
    const result = commit(repo);
    assert.equal(result.code, 0, result.stderr);
  });

  it("pushes the merged branch without charging it for main", () => {
    updateBranchMerge("pushed");
    const result = push(repo, head());
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /fatal/);
  });

  it("still blocks the branch's own slop on push", () => {
    updateBranchMerge("pushed");
    writeFileSync(join(repo, "sdk/src/c.ts"), "export const c = d as any;\n");
    git("commit", "-qam", "cast", "--no-verify");
    const result = push(repo, head());
    assert.equal(result.status, 1);
    assert.match(result.stderr, /sdk\/src\/c\.ts`: as-any \+1/);
  });

  it("charges a local merge that only looks like it brought in main", () => {
    // A feature branch built on origin/main contains it, as main would.
    git("reset", "-q", "--hard");
    git("checkout", "-q", "-B", "feature", "origin/main");
    writeFileSync(join(repo, "sdk/src/f.ts"), "export const f = g as any;\n");
    git("add", ".");
    git("commit", "-qm", "feature cast", "--no-verify");
    startFromWork("lookalike");
    git(
      "merge",
      "-q",
      "--no-ff",
      "-m",
      "Merge branch 'main' into lookalike",
      "feature",
    );
    const result = push(repo, head());
    assert.equal(result.status, 1);
    assert.match(result.stderr, /sdk\/src\/f\.ts`: as-any \+1/);
  });
});

describe("a merge where both sides changed the same file", () => {
  const { repo, git } = makeRepo();
  after(() => rmSync(repo, { recursive: true, force: true }));
  main(repo, {});
  const plain = (name) => `export const ${name} = 1;\n`;
  const cast = (name) => `export const ${name} = x as any;\n`;
  const filler = (name, lines) =>
    Array.from({ length: lines }, (_, i) => plain(`${name}${i}`)).join("");
  const write = (files) => {
    for (const [path, text] of Object.entries(files)) {
      const file = join(repo, "sdk/src", path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    git("add", ".");
  };
  const middle = filler("middle", 40);
  const blob = (path) => git("show", `:sdk/src/${path}`);

  /** Both sides edit `conflict.ts` too, so git stops for a resolution. */
  const startMerge = ({ base, ours, theirs }) => {
    git("reset", "-q", "--hard");
    git("checkout", "-q", "-B", "base", "origin/main");
    write({ ...base, "conflict.ts": plain("start") });
    git("commit", "-qm", "base", "--no-verify");
    git("checkout", "-q", "-B", "theirs");
    write({ ...theirs, "conflict.ts": plain("theirs") });
    git("commit", "-qm", "theirs", "--no-verify");
    git("checkout", "-q", "-B", "ours", "base");
    write({ ...ours, "conflict.ts": plain("ours") });
    git("commit", "-qm", "ours", "--no-verify");
    const merge = spawnSync("git", ["merge", "-q", "theirs"], { cwd: repo });
    assert.equal(merge.status, 1);
    assert.equal(
      git("diff", "--name-only", "--diff-filter=U").trim(),
      "sdk/src/conflict.ts",
    );
  };
  const moves = {
    base: { "a.ts": cast("a"), "b.ts": cast("b"), "shared.ts": middle },
    ours: { "a.ts": plain("a"), "shared.ts": cast("a") + middle },
    theirs: { "b.ts": plain("b"), "shared.ts": middle + cast("b") },
  };

  it("passes when each side moved a cast into it", () => {
    startMerge(moves);
    write({ "conflict.ts": plain("resolved") });
    const result = commit(repo);
    assert.equal(result.code, 0, result.stderr);
  });

  it("passes when each side added a cast to it", () => {
    startMerge({
      base: { "shared.ts": middle },
      ours: { "shared.ts": cast("a") + middle },
      theirs: { "shared.ts": middle + cast("b") },
    });
    write({ "conflict.ts": plain("resolved") });
    const result = commit(repo);
    assert.equal(result.code, 0, result.stderr);
  });

  it("credits a cast dropped by staging a file as one parent has it", () => {
    startMerge({
      base: { "c.ts": plain("c"), "d.ts": plain("d") },
      ours: { "d.ts": cast("d") },
      theirs: { "c.ts": cast("c") },
    });
    // c.ts as HEAD has it and d.ts as MERGE_HEAD has it each drop a cast.
    write({
      "c.ts": plain("c"),
      "d.ts": plain("d"),
      "conflict.ts": cast("resolved") + cast("again"),
    });
    const result = commit(repo);
    assert.equal(result.code, 0, result.stderr);
  });

  it("blocks a cast the resolution adds to it or to the conflict", () => {
    startMerge(moves);
    write({
      "conflict.ts": cast("resolved"),
      "shared.ts": blob("shared.ts") + cast("extra"),
    });
    const blocked = commit(repo);
    assert.equal(blocked.code, 1);
    assert.match(blocked.stderr, /sdk\/src\/conflict\.ts`: as-any \+1/);
    assert.match(blocked.stderr, /sdk\/src\/shared\.ts`: as-any \+1/);
  });

  it("gives test advice only for what the resolution adds", () => {
    const dir = "../../mcpjam-inspector/client/src/__tests__";
    const now = (name) => `export const ${name} = Date.now();\n`;
    startMerge({
      base: { [`${dir}/shared.test.ts`]: middle },
      ours: { [`${dir}/shared.test.ts`]: now("a") + middle },
      theirs: {
        [`${dir}/shared.test.ts`]: middle + now("b"),
        [`${dir}/theirs.test.ts`]: now("c"),
      },
    });
    write({ "conflict.ts": plain("resolved") });
    const ratchet = () =>
      execFileSync("node", ["scripts/slop/ratchet.mjs", "--staged"], {
        cwd: repo,
        encoding: "utf8",
      });
    assert.doesNotMatch(ratchet(), /Test advice/);
    const merged = git("show", ":mcpjam-inspector/client/src/__tests__/shared.test.ts");
    write({ [`${dir}/shared.test.ts`]: merged + now("extra") });
    const report = ratchet();
    assert.match(report, /shared\.test\.ts` clock \+1/);
    assert.doesNotMatch(report, /theirs\.test\.ts/);
  });

  it("charges only the resolution for crossing the line budget", () => {
    const body = filler("line", FILE_BUDGET - 30);
    startMerge({
      base: { "shared.ts": body, "near.ts": body },
      ours: {
        "shared.ts": filler("ours", 20) + body,
        "near.ts": filler("ours", 5) + body,
      },
      theirs: {
        "shared.ts": body + filler("theirs", 20),
        "near.ts": body + filler("theirs", 5),
      },
    });
    write({
      "conflict.ts": plain("resolved"),
      "near.ts": blob("near.ts") + filler("extra", 40),
    });
    const blocked = commit(repo);
    assert.equal(blocked.code, 1);
    assert.match(blocked.stderr, /sdk\/src\/near\.ts: \d+ -> \d+ lines/);
    assert.doesNotMatch(blocked.stderr, /shared\.ts/);
    write({ "near.ts": filler("ours", 5) + body + filler("theirs", 5) });
    const result = commit(repo);
    assert.equal(result.code, 0, result.stderr);
  });
});
