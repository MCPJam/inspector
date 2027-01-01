import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

const root = fileURLToPath(new URL("../../", import.meta.url));
const workflow = yaml.load(
  readFileSync(
    process.env.PROD_CANARY_WORKFLOW ??
      path.join(root, ".github/workflows/prod-canary.yml"),
    "utf8"
  )
);

test("a missing key reaches the diagnosis step", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "canary-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = path.join(dir, "output");
  writeFileSync(output, "");
  const step = workflow.jobs.probe.steps.find((s) => s.id === "v1");
  spawnSync("bash", ["-e", "-c", step.run], {
    env: {
      PATH: process.env.PATH,
      BASE_URL: "http://127.0.0.1:9",
      GITHUB_OUTPUT: output,
    },
  });
  const status = /^status=(.*)$/m.exec(readFileSync(output, "utf8"))?.[1];
  const post = workflow.jobs.probe.steps.find(
    (s) => s.name === "Post the diagnosis"
  );
  assert.ok(status, "the step must report a status");
  assert.ok(
    post.if.includes(`steps.v1.outputs.status == '${status}'`),
    `status ${status} must trigger the diagnosis`
  );
});
