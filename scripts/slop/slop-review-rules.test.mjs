import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { checkEdit } from "./hook.mjs";
import { RULES, countFile } from "./rules.mjs";
import { spawnsWithoutErrorListener } from "./review-rules.mjs";

const RATCHET = fileURLToPath(new URL("./ratchet.mjs", import.meta.url));
const CHILD_PROCESS = 'import { spawn, fork } from "node:child_process";\n';
const spawns = (body) =>
  spawnsWithoutErrorListener(CHILD_PROCESS + body, "a.ts").length;

describe("review rules", () => {
  it("runs through countFile like the other rules", () => {
    const text = `${CHILD_PROCESS}const child = spawn("x");\n`;
    const counts = countFile("sdk/src/x.ts", text);
    assert.equal(counts["spawn-without-error-listener"], 1);
  });

  it("counts a spawned child that nothing listens to for errors", () => {
    assert.equal(
      spawns('const child = spawn("codex", args);\nchild.on("exit", done);\n'),
      1,
    );
    assert.equal(spawns('const child: ChildProcess = spawn("x");\n'), 1);
    assert.equal(spawns('let worker;\nworker = fork("w.js");\n'), 1);
    assert.equal(
      spawns('this.child = cp.spawn("x");\nthis.child.on("exit", f);\n'),
      1,
    );
    assert.equal(
      spawns('const child = spawn("x");\nchild.on("exit", f).on("close", g);\n'),
      1,
    );
  });

  it("does not count a child with an error listener, or one handed elsewhere", () => {
    assert.equal(
      spawns('const child = spawn("x");\nchild.on("error", reject);\n'),
      0,
    );
    assert.equal(
      spawns("const child = spawn(\"x\");\nchild.once('error', reject);\n"),
      0,
    );
    assert.equal(
      spawns('const child = spawn("x");\nawait once(child, "error");\n'),
      0,
    );
    assert.equal(spawns('const child = spawn("x").on("error", reject);\n'), 0);
    assert.equal(
      spawns('const child = spawn("x");\nchild.on("exit", f).on("error", g);\n'),
      0,
    );
    assert.equal(
      spawns('this.child = spawn("x");\nthis.child?.on("error", f);\n'),
      0,
    );
    assert.equal(spawns('return spawn("x", { stdio: "inherit" });\n'), 0);
    assert.equal(spawns('const src = `const child = spawn("x");`;\n'), 0);
    assert.deepEqual(
      spawnsWithoutErrorListener('const child = spawn("x");\n', "a.ts"),
      [],
      "spawn from a module that is not child_process",
    );
  });

  it("matches a listener only in the scope of the child it names", () => {
    const first =
      'function a() {\n  const child = spawn("x");\n  child.on("error", f);\n}\n';
    const second = 'function b() {\n  const child = spawn("y");\n}\n';
    assert.equal(spawns(first + second), 1);
    assert.equal(spawns(first), 0);
    assert.equal(
      spawns(
        'class R {\n  start() { this.child = spawn("x"); }\n  watch() { this.child.on("error", f); }\n}\n',
      ),
      0,
    );
  });

  it("does not see a listener a helper adds to a child passed to it", () => {
    assert.equal(
      spawns('const child = spawn("x");\nawait waitForExit(child);\n'),
      1,
    );
  });

  it("prints the fix from the edit hook", () => {
    const after = `${CHILD_PROCESS}const child = spawn("x");\n`;
    const problem = checkEdit("sdk/src/a.ts", {
      before: "",
      after,
      fileBefore: "",
      fileAfter: after,
    });
    assert.match(problem, /no `error` listener: \+1\. Add `child\.on/);
  });
});

describe("review rules in the ratchet", () => {
  const repo = mkdtempSync(join(tmpdir(), "slop-warn-"));
  after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: repo });
  const write = (path, text) => writeFileSync(join(repo, path), text);
  const run = (env = {}) => {
    const { status, stdout } = spawnSync("node", [RATCHET, "--base", "base"], {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_STEP_SUMMARY: "",
        GITHUB_ACTIONS: "true",
        ...env,
      },
    });
    const annotated = [...stdout.matchAll(/^::warning file=(.+),line=(\d+)::/gm)];
    return { status, stdout, lines: annotated.map((m) => `${m[1]}:${m[2]}`) };
  };

  const old = 'function old() {\n  const child = spawn("x");\n}\n';
  const handled =
    'function ok() {\n  const child = spawn("x");\n  child.on("error", f);\n}\n';
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  write("a.ts", CHILD_PROCESS + old + handled);
  git("add", ".");
  git("commit", "-qm", "base");
  git("tag", "base");

  it("warns on the added line, not on existing ones, and passes", () => {
    const added = 'function b() {\n  const child = spawn("x");\n}\n';
    write("a.ts", CHILD_PROCESS + added + old + handled);
    const result = run();
    assert.equal(result.status, 0);
    assert.deepEqual(result.lines, ["a.ts:3"]);
    assert.match(result.stdout, /Warnings \(non-blocking\)/);
    // hook.mjs blocks the end of a turn on this line.
    assert.doesNotMatch(result.stdout, /Files that added to a rising rule/);
  });

  it("warns on the child whose listener was removed", () => {
    const unhandled = handled.replace('  child.on("error", f);\n', "");
    write("a.ts", `// moved down\n${CHILD_PROCESS}${old}${unhandled}`);
    assert.deepEqual(run().lines, ["a.ts:7"]);
  });

  it("escapes the path of a new file, and annotates only in GitHub Actions", () => {
    write("a.ts", CHILD_PROCESS + old + handled);
    write("b,c.ts", CHILD_PROCESS + old);
    assert.deepEqual(run().lines, ["b%2Cc.ts:3"]);
    const local = run({ GITHUB_ACTIONS: "" });
    assert.equal(local.status, 0);
    assert.deepEqual(local.lines, []);
    assert.match(local.stdout, /`b,c\.ts:3`/);
  });

  it("still fails when another rule rises with it", () => {
    write("d.ts", "export const d = c as any;\n");
    const result = run();
    assert.equal(result.status, 1);
    assert.deepEqual(result.lines, ["b%2Cc.ts:3"]);
    assert.match(result.stdout, /d\.ts`: as-any \+1/);
  });

  it("warns for no other rule", () => {
    assert.deepEqual(
      RULES.filter((rule) => rule.warnOnly).map((rule) => rule.id),
      ["spawn-without-error-listener"],
    );
  });
});
