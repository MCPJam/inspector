import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { parse } from "yaml";

const workflow = parse(
  readFileSync(
    new URL("../../../.github/workflows/release.yml", import.meta.url),
    "utf8"
  )
);
const shipped = workflow.jobs.shipped;
const shippedGate = shipped.steps.find(
  ({ name }) => name === "Require that this run shipped"
);
const verifyStep = shipped.steps.find(
  ({ name }) => name === "Verify published Inspector artifacts"
);

function executeRun(run, overrides = {}) {
  const sandbox = mkdtempSync(join(tmpdir(), "release-artifact-check-"));
  const binDir = join(sandbox, "bin");
  const runnerTemp = join(sandbox, "runner-temp");
  const npmCallsPath = join(sandbox, "npm-calls");
  const dockerCallsPath = join(sandbox, "docker-calls");
  mkdirSync(binDir);
  mkdirSync(runnerTemp);

  for (const [name, callPath, exitVariable] of [
    ["npm", npmCallsPath, "NPM_EXIT"],
    ["docker", dockerCallsPath, "DOCKER_EXIT"],
  ]) {
    const executable = join(binDir, name);
    writeFileSync(
      executable,
      `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "$${name.toUpperCase()}_CALLS"\nexit "$${exitVariable}"\n`,
      "utf8"
    );
    chmodSync(executable, 0o755);
  }

  try {
    const result = spawnSync("bash", ["-e", "-c", run], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${binDir}${delimiter}${process.env.PATH ?? ""}`,
        RUNNER_TEMP: runnerTemp,
        INSPECTOR_VERSION: "3.26.1",
        NPM_CALLS: npmCallsPath,
        DOCKER_CALLS: dockerCallsPath,
        NPM_EXIT: "0",
        DOCKER_EXIT: "0",
        ...overrides,
      },
    });
    const readCalls = (path) =>
      existsSync(path)
        ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean)
        : [];
    return {
      status: result.status,
      stderr: result.stderr,
      stdout: result.stdout,
      npmCalls: readCalls(npmCallsPath),
      dockerCalls: readCalls(dockerCallsPath),
      runnerTempContents: readdirSync(runnerTemp),
    };
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

const defaultGateEnv = {
  PUBLISH_ANY: "false",
  PUBLISH_INSPECTOR: "false",
  DESKTOP_ONLY: "false",
  PUBLISHED: "skipped",
  DOCKER_PUBLISHED: "skipped",
  FINALIZED: "skipped",
};

test("shipped waits for the existing publish jobs and gates the install check", () => {
  assert.ok(shipped.needs.includes("publish-packages"));
  assert.ok(shipped.needs.includes("docker-publish"));
  assert.ok(shippedGate);
  assert.ok(verifyStep);
  assert.match(verifyStep.if, /publish_inspector/);
  assert.match(verifyStep.if, /publish-packages\.result == 'success'/);
  assert.match(verifyStep.if, /docker-publish\.result == 'success'/);
  assert.equal(
    verifyStep.env.INSPECTOR_VERSION,
    "${{ needs.preflight.outputs.inspector_version }}"
  );
});

test("installs and pulls only the exact versioned Inspector artifacts", () => {
  const result = executeRun(verifyStep.run);
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.npmCalls[0],
    /^install --prefix \S+ --no-audit --no-fund @mcpjam\/inspector@3\.26\.1$/
  );
  assert.deepEqual(result.dockerCalls, [
    "pull mcpjam/mcp-inspector:v3.26.1",
  ]);
  assert.doesNotMatch(result.npmCalls.join("\n"), /@latest/);
  assert.doesNotMatch(result.dockerCalls.join("\n"), /:latest/);
  assert.deepEqual(result.runnerTempContents, []);
});

test("an npm install failure stops before Docker and cleans the temp directory", () => {
  const result = executeRun(verifyStep.run, { NPM_EXIT: "37" });
  assert.notEqual(result.status, 0);
  assert.equal(result.npmCalls.length, 1);
  assert.deepEqual(result.dockerCalls, []);
  assert.deepEqual(result.runnerTempContents, []);
});

test("a Docker pull failure fails the artifact check and cleans the temp directory", () => {
  const result = executeRun(verifyStep.run, { DOCKER_EXIT: "41" });
  assert.notEqual(result.status, 0);
  assert.equal(result.npmCalls.length, 1);
  assert.deepEqual(result.dockerCalls, [
    "pull mcpjam/mcp-inspector:v3.26.1",
  ]);
  assert.deepEqual(result.runnerTempContents, []);
});

test("Docker publish failure blocks Inspector releases only", () => {
  const inspector = executeRun(shippedGate.run, {
    ...defaultGateEnv,
    PUBLISH_ANY: "true",
    PUBLISH_INSPECTOR: "true",
    PUBLISHED: "success",
    DOCKER_PUBLISHED: "failure",
  });
  assert.notEqual(inspector.status, 0);

  const nonInspector = executeRun(shippedGate.run, {
    ...defaultGateEnv,
    PUBLISH_ANY: "true",
    PUBLISHED: "success",
    DOCKER_PUBLISHED: "failure",
  });
  assert.equal(nonInspector.status, 0, nonInspector.stderr);
});

test("non-Inspector and desktop-only releases accept skipped Docker publication", () => {
  const nonInspector = executeRun(shippedGate.run, {
    ...defaultGateEnv,
    PUBLISH_ANY: "true",
    PUBLISHED: "success",
  });
  assert.equal(nonInspector.status, 0, nonInspector.stderr);

  const desktopOnly = executeRun(shippedGate.run, {
    ...defaultGateEnv,
    DESKTOP_ONLY: "true",
    FINALIZED: "success",
  });
  assert.equal(desktopOnly.status, 0, desktopOnly.stderr);
});
