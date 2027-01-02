// lint.yml must run the em dash and agent parity checks on every pull request,
// and `Build and Test` must fail unless they succeeded. This reads the workflow
// as text and runs its gate script; it cannot run GitHub's job scheduler, so
// "every pull request" rests on the job having nothing that could skip it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ciScope } from "./ci-scope.mjs";

const root = new URL("../../", import.meta.url);
const workflow = readFileSync(new URL(".github/workflows/lint.yml", root), "utf8")
  .replace(/\r\n/g, "\n")
  .replace(/^\s*#.*\n/gm, "");

/** The lines under `key:` at `indent` spaces, up to the next key that shallow. */
function block(source, key, indent) {
  const lines = source.split("\n");
  const start = lines.findIndex((l) =>
    new RegExp(`^ {${indent}}${key}:`).test(l)
  );
  assert.notEqual(start, -1, `lint.yml has no ${key}`);
  const length = lines
    .slice(start + 1)
    .findIndex((l) => l.trim() && l.search(/\S/) <= indent);
  return lines
    .slice(start, length === -1 ? undefined : start + 1 + length)
    .join("\n");
}

const job = block(workflow, "text-checks", 2);
const gate = block(workflow, "build-and-test", 2);

test("every pull request starts the workflow", () => {
  const on = block(workflow, "on", 0);
  assert.match(on, /^  pull_request:\n  workflow_call:/m, "no filters");
  assert.doesNotMatch(workflow, /pull_request_target/);
});

test("nothing can skip the job or hide its failure", () => {
  assert.doesNotMatch(job, /^    (if|needs|strategy|uses):/m);
  assert.doesNotMatch(job, /continue-on-error/);
  // The one step condition lets parity report after the em dash check fails.
  assert.deepEqual(job.match(/^ {6,8}(- )?if:.*$/gm), [
    "        if: ${{ !cancelled() }}",
  ]);
});

test("fork code gets no secret and a read-only token", () => {
  assert.equal(
    block(job, "permissions", 4).trim(),
    "permissions:\n      contents: read"
  );
  assert.doesNotMatch(job, /secrets\.|github\.token|github\.event/);
  assert.match(job, /persist-credentials: false/);
  assert.match(job, /npm ci --ignore-scripts /);
});

test("the job runs both checks", () => {
  for (const [dir, file] of [
    ["client", "src/lib/__tests__/em-dash-ratchet.test.ts"],
    ["server", "routes/v1/__tests__/agent-parity.test.ts"],
  ]) {
    assert.ok(existsSync(new URL(`mcpjam-inspector/${dir}/${file}`, root)), file);
    assert.ok(job.includes(`vitest run ${file}\n`) || job.endsWith(file), file);
  }
});

// The scope step decides differently for these, and the job ignores it. Fork
// and same-repository pull requests change the same files; the job reads
// neither the scope outputs nor the event payload (asserted above).
test("docs-only changes skip the scoped jobs, not this one", () => {
  const scope = (files) =>
    ciScope({
      isPullRequest: true,
      files,
      workspaces: [
        { dir: "mcpjam-inspector", name: "@mcpjam/inspector", deps: [] },
      ],
      filesNaming: () => [],
    });
  assert.equal(scope(["mcpjam-inspector/client/src/App.tsx"]).build, true);
  assert.equal(scope(["docs/index.mdx"]).build, false);
  assert.doesNotMatch(job, /needs\.scope/);
});

test(
  "Build and Test passes only when the job succeeded",
  { skip: process.platform === "win32" },
  () => {
    assert.match(gate, /^    needs: \[[^\]]*\btext-checks\b[^\]]*\]$/m);
    assert.match(gate, /^    if: \$\{\{ !cancelled\(\) \}\}$/m);
    assert.match(
      gate,
      /TEXT_CHECKS: \$\{\{ needs\.text-checks\.result \}\}/
    );
    const script = gate.split("run: |\n")[1];
    const names = [...gate.matchAll(/^          ([A-Z_]+): \$\{\{/gm)].map(
      (m) => m[1]
    );
    const run = (textChecks) =>
      spawnSync("bash", ["-eo", "pipefail", "-c", script], {
        encoding: "utf8",
        env: {
          ...Object.fromEntries(names.map((n) => [n, "success"])),
          TEXT_CHECKS: textChecks,
          PATH: process.env.PATH,
        },
      });
    assert.equal(run("success").status, 0);
    for (const result of ["failure", "skipped", "cancelled", ""]) {
      const { status, stdout } = run(result);
      assert.equal(status, 1, `'${result}' passed`);
      assert.match(stdout, /Text checks finished as/);
    }
  }
);
