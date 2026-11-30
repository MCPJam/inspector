import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { resolveSmokeCliVersion } from "./cli-release-smoke.mjs";

test("post-publish smoke selects the CLI for matching, other-major and absent publication metadata", async () => {
  assert.equal(
    await resolveSmokeCliVersion("6", "6.4.5", async () => "6.4.5"),
    "6.4.5",
  );
  assert.equal(
    await resolveSmokeCliVersion("6", "7.0.0", async () => "6.4.5"),
    "6.4.5",
  );
  assert.equal(
    await resolveSmokeCliVersion("6", undefined, async () => "6.4.5"),
    "6.4.5",
  );
});

test("post-publish smoke waits for npm propagation and pins the new version", async () => {
  const waits = [];
  let reads = 0;
  const version = await resolveSmokeCliVersion(
    "6",
    "6.4.5",
    async () => (++reads < 3 ? "6.4.4" : "6.4.5"),
    async (ms) => {
      waits.push(ms);
    },
  );
  assert.equal(version, "6.4.5");
  assert.equal(reads, 3);
  assert.deepEqual(waits, [5000, 5000]);
});

test("post-publish smoke bounds retries and never smokes the previous release", async () => {
  let reads = 0;
  const waits = [];
  await assert.rejects(
    resolveSmokeCliVersion(
      "6",
      "6.4.5",
      async () => {
        reads++;
        return "6.4.4";
      },
      async (ms) => {
        waits.push(ms);
      },
    ),
    /published CLI/,
  );
  assert.equal(reads, 6);
  assert.deepEqual(waits, Array(5).fill(5000));
});

test("every CLI publish runs the action smoke after publication, even without action edits", async () => {
  const workflow = await readFile(
    new URL("../../.github/workflows/release.yml", import.meta.url),
    "utf8",
  );
  const smoke = workflow.match(
    /\n  evals-cli-release-smoke:\n([\s\S]*?)(?=\n  [\w-]+:)/,
  )?.[1];
  assert.ok(smoke);
  assert.match(smoke, /needs: \[preflight, verified, publish-packages\]/);
  assert.match(smoke, /outputs\.publish_cli == 'true'/);
  assert.doesNotMatch(smoke, /evals_action_changed/);
  assert.match(smoke, /needs\.publish-packages\.result == 'success'/);
  assert.match(smoke, /verify-published-cli: true/);
  const called = await readFile(
    new URL("../../.github/workflows/evals-action-smoke.yml", import.meta.url),
    "utf8",
  );
  assert.match(called, /resolveSmokeCliVersion/);
  assert.match(called, /cli-version: \$\{\{ steps\.cli\.outputs\.version \}\}/);
  const finish = workflow.slice(workflow.indexOf("\n  announce-finish:"));
  assert.match(finish.split("\n    if:")[0], /evals-cli-release-smoke/);
});
