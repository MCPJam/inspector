// Runs prod-canary.yml's own step scripts, read from the YAML, against local
// fixtures. Every key and id here is made up; nothing leaves this machine.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const root = fileURLToPath(new URL("../../", import.meta.url));
const workflow = parse(
  readFileSync(
    process.env.PROD_CANARY_WORKFLOW ??
      path.join(root, ".github/workflows/prod-canary.yml"),
    "utf8"
  )
);
const steps = workflow.jobs.probe.steps;
const v1 = steps.find((s) => s.id === "v1");
const mcp = steps.find((s) => s.id === "mcp");
const post = steps.find((s) => s.name === "Post the diagnosis");

const KEYS = {
  valid: "fixture-key-valid",
  revoked: "fixture-key-revoked",
  notFound: "fixture-key-404",
  noId: "fixture-key-no-id",
};
const ACCOUNT_ID = "fixture-account-id";

let server;
let baseUrl;
let dir;

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "canary-"));
  server = createServer((req, res) => {
    const key = req.headers.authorization?.replace("Bearer ", "");
    const [status, body] = {
      [KEYS.valid]: [200, { id: ACCOUNT_ID }],
      [KEYS.revoked]: [401, { error: "revoked" }],
      [KEYS.noId]: [200, {}],
    }[key] ?? [404, { error: "not found" }];
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Runs a step the way Actions runs a `run:` block without a `shell:`. */
async function runStep(step, env) {
  const outputFile = path.join(dir, "output");
  writeFileSync(outputFile, "");
  const { code, log } = await new Promise((resolve) => {
    execFile(
      "bash",
      // The steps' scratch files go in this run's own directory.
      ["-e", "-c", step.run.replaceAll("/tmp/", `${dir}/`)],
      { env: { PATH: process.env.PATH, GITHUB_OUTPUT: outputFile, ...env } },
      (error, stdout, stderr) =>
        resolve({ code: error?.code ?? 0, log: stdout + stderr })
    );
  });
  const written = readFileSync(outputFile, "utf8");
  const outputs = {};
  for (const m of written.matchAll(/^(\w+)(?:<<EOF\n([\s\S]*?)\nEOF|=(.*))$/gm))
    outputs[m[1]] = (m[2] ?? m[3]).trim();
  return { code, log, outputs, written };
}

/** The diagnosis step's `if`, which is also valid JavaScript once looked up. */
function diagnosisRuns(results) {
  const expression = post.if
    .replace(/steps\.(\w+)\.outputs\.(\w+)/g, "read('$1', '$2')")
    .replace(/([!=])=/g, "$1==");
  return new Function("read", `return ${expression};`)(
    (id, name) => results[id]?.[name] ?? ""
  );
}

/** Runs the diagnosis with no webhook, so it prints the message it would post. */
function diagnose({ app = {}, v1 = {}, mcp = {} }) {
  return runStep(post, {
    BASE_URL: baseUrl,
    APP_FAILURES: app.failures ?? "",
    APP_DETAILS: app.details ?? "",
    ORIGIN_5XX_RAY: app.origin_5xx_ray ?? "",
    V1_STATUS: v1.status ?? "",
    V1_DETAIL: v1.detail ?? "",
    MCP_STATUS: mcp.status ?? "",
    MCP_DETAIL: mcp.detail ?? "",
    RUN_URL: "https://example.invalid/run",
  });
}

const HEADLINES = {
  not_configured:
    /signed-in check did not run because CANARY_API_KEY is not configured\. This is not evidence of an outage/,
  credential_rejected: /BLIND — its credential was rejected/,
  failed: /the public API is failing/,
};

for (const [name, key, status] of [
  ["a valid key", KEYS.valid, "ok"],
  ["a missing key", undefined, "not_configured"],
  ["an empty key", "", "not_configured"],
  ["a revoked key (401)", KEYS.revoked, "credential_rejected"],
  ["a 404", KEYS.notFound, "failed"],
  ["a 200 with no id", KEYS.noId, "failed"],
]) {
  test(`signed-in check: ${name} is ${status}`, async () => {
    const env = { BASE_URL: `${baseUrl}/` };
    if (key !== undefined) env.CANARY_API_KEY = key;
    const check = await runStep(v1, env);
    assert.equal(check.code, 0, check.log);
    assert.equal(check.outputs.status, status);

    const red = diagnosisRuns({
      control: { ok: "true" },
      v1: check.outputs,
    });
    assert.equal(red, status !== "ok");
    let log = check.log + check.written;
    if (status === "ok") {
      assert.match(check.log, /Signed-in check ran/);
      assert.ok(!log.includes(ACCOUNT_ID), "the account id must stay private");
    } else {
      const diagnosis = await diagnose({ v1: check.outputs });
      assert.notEqual(diagnosis.code, 0);
      assert.match(diagnosis.log, HEADLINES[status]);
      for (const [other, headline] of Object.entries(HEADLINES))
        if (other !== status) assert.doesNotMatch(diagnosis.log, headline);
      log += diagnosis.log;
    }
    for (const fixtureKey of Object.values(KEYS))
      assert.ok(!log.includes(fixtureKey), "a key was printed");
  });
}

// An API outage and a missing key cannot come out of one run: without a key
// the API is never asked.
test("an outage in the same run keeps the headline over a missing key", async () => {
  const v1Outputs = (await runStep(v1, { BASE_URL: baseUrl })).outputs;
  for (const [results, headline] of [
    [{ app: { failures: "/health " } }, /the app probe failed/],
    [{ mcp: { status: "failed" } }, /MCP target probe is failing/],
  ]) {
    const { log } = await diagnose({ v1: v1Outputs, ...results });
    assert.match(log, headline);
    assert.doesNotMatch(log, /^:warning:.*not configured/m);
    assert.match(log, /\*Public API probe:\*\n.*did not run/);
  }
});

test("a broken runner network reports nothing", () => {
  assert.equal(
    diagnosisRuns({
      control: { ok: "false" },
      v1: { status: "not_configured" },
    }),
    false
  );
});

/** Runs the MCP step with an `npm` that stands in for the CLI. */
function probe({ stdout = "", exit = 0, installs = true }) {
  const npm = path.join(dir, "npm");
  writeFileSync(
    npm,
    `#!/bin/sh
case "$*" in
  *--version) ${installs ? "echo 0.0.0-fixture" : "exit 1"} ;;
  *) printf '%s' "$FIXTURE_STDOUT"; exit ${exit} ;;
esac
`
  );
  chmodSync(npm, 0o755);
  return runStep(mcp, {
    PATH: `${dir}:${process.env.PATH}`,
    CLI_VERSION: workflow.env.CLI_VERSION,
    MCP_TARGET_URL: `${baseUrl}/mcp`,
    FIXTURE_STDOUT: stdout,
  });
}

for (const [name, fixture, status] of [
  ["ready", { stdout: '{"status":"ready"}' }, "ok"],
  ["oauth_required", { stdout: '{"status":"oauth_required"}' }, "ok"],
  ["reachable", { stdout: '{"status":"reachable"}' }, "failed"],
  ["error", { stdout: '{"status":"error"}', exit: 1 }, "failed"],
  ["an unknown status", { stdout: '{"status":"new"}' }, "failed"],
  ["no JSON", { stdout: "boom" }, "failed"],
  ["a failed install", { installs: false }, "inconclusive"],
]) {
  test(`MCP probe: ${name} is ${status}`, async () => {
    const result = await probe(fixture);
    assert.equal(result.code, 0, result.log);
    assert.equal(result.outputs.status, status);
    assert.equal(
      diagnosisRuns({ control: { ok: "true" }, mcp: result.outputs }),
      status === "failed"
    );
    if (status !== "inconclusive")
      assert.match(result.log, /running @mcpjam\/cli 0\.0\.0-fixture/);
  });
}

test("the CLI is pinned to an exact version", () => {
  assert.match(workflow.env.CLI_VERSION, /^\d+\.\d+\.\d+$/);
});
