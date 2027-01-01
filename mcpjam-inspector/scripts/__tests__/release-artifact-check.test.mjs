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

const portableTimeoutRunner = `const { spawn } = require("node:child_process");
const args = process.argv.slice(2);
const signalNumbers = { SIGTERM: 15, SIGKILL: 9, SIGINT: 2 };
const parseDuration = (value) => {
  const match = /^(\\d+(?:\\.\\d+)?)(ms|s|m|h)?$/.exec(value);
  if (!match) throw new Error("Unsupported timeout duration: " + value);
  const multiplier = { ms: 1, s: 1000, m: 60000, h: 3600000 }[match[2] || "s"];
  return Number(match[1]) * multiplier;
};
let timeoutSignal = "SIGTERM";
let killAfterMs = 0;
while (args[0] && args[0].startsWith("--")) {
  const option = args.shift();
  if (option.startsWith("--signal=")) {
    const signal = option.slice("--signal=".length);
    timeoutSignal = signal.startsWith("SIG") ? signal : "SIG" + signal;
  } else if (option.startsWith("--kill-after=")) {
    killAfterMs = parseDuration(option.slice("--kill-after=".length));
  }
}
const timeoutMs = parseDuration(args.shift());
const command = args.shift();
if (!command) process.exit(125);
const child = spawn(command, args, { stdio: "inherit", detached: process.platform !== "win32" });
let timedOut = false;
let killedAfterGrace = false;
let killTimer;
const signalChild = (signal) => {
  if (!child.pid) return;
  try {
    process.kill(process.platform === "win32" ? child.pid : -child.pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
};
const timeoutTimer = setTimeout(() => {
  timedOut = true;
  signalChild(timeoutSignal);
  if (killAfterMs > 0) {
    killTimer = setTimeout(() => {
      killedAfterGrace = true;
      signalChild("SIGKILL");
    }, killAfterMs);
  }
}, timeoutMs);
child.once("error", (error) => {
  clearTimeout(timeoutTimer);
  process.stderr.write(error.message + "\\n");
  process.exit(127);
});
child.once("close", (code, signal) => {
  clearTimeout(timeoutTimer);
  clearTimeout(killTimer);
  if (timedOut) process.exit(killedAfterGrace ? 137 : 124);
  process.exit(code ?? 128 + (signalNumbers[signal] || 1));
});
`;

function executeRun(run, overrides = {}, { portable = false } = {}) {
  const sandbox = mkdtempSync(join(tmpdir(), "release-artifact-check-"));
  const binDir = join(sandbox, "bin");
  const runnerTemp = join(sandbox, "runner-temp");
  const npmCallsPath = join(sandbox, "npm-calls");
  const dockerCallsPath = join(sandbox, "docker-calls");
  const timeoutCallsPath = join(sandbox, "timeout-calls");
  const npmViewCountPath = join(sandbox, "npm-view-count");
  const timeoutRunnerPath = join(sandbox, "timeout-runner.cjs");
  const bashEnvPath = join(sandbox, "bash-env");
  mkdirSync(binDir);
  mkdirSync(runnerTemp);

  const nativeTimeout =
    process.platform === "linux" && !portable
      ? (process.env.PATH?.split(delimiter)
          .map((directory) => join(directory, "timeout"))
          .find(existsSync) ?? "")
      : "";
  writeFileSync(timeoutRunnerPath, portableTimeoutRunner, "utf8");
  if (portable) writeFileSync(bashEnvPath, "unset EPOCHREALTIME\n", "utf8");

  const npmExecutable = join(binDir, "npm");
  const npmScript = [
    "#!/usr/bin/env bash",
    'printf \'%s\\n\' "$*" >> "$NPM_CALLS"',
    'if [[ "$*" == *" view @mcpjam/inspector@"* ]]; then',
    "  count=0",
    '  if [[ -f "$NPM_VIEW_COUNT" ]]; then read -r count < "$NPM_VIEW_COUNT"; fi',
    "  count=$((count + 1))",
    '  printf \'%s\\n\' "$count" > "$NPM_VIEW_COUNT"',
    '  case "$count" in',
    '    1) outcome="$NPM_VIEW_RESULT_1" ;;',
    '    2) outcome="$NPM_VIEW_RESULT_2" ;;',
    '    *) outcome="$NPM_VIEW_RESULT_3" ;;',
    "  esac",
    '  case "$outcome" in',
    "    fetch-timeout) printf 'npm error code FETCH_ERROR\\nnpm error errno FETCH_ERROR\\nnpm error network timeout at: local registry\\n' >&2; exit 1 ;;",
    "    exit-124) exit 124 ;;",
    "    exit-137) exit 137 ;;",
    "    exit-143) exit 143 ;;",
    '    visible) printf \'%s\\n\' "$INSPECTOR_VERSION"; exit 0 ;;',
    "    missing) printf 'npm error code ETARGET\\n' >&2; exit 1 ;;",
    "    not-found) printf 'npm error code E404\\n' >&2; exit 1 ;;",
    "    error) printf 'npm error code E401\\n' >&2; exit 19 ;;",
    '    late|hang) sleep "$NPM_VIEW_DELAY_SECONDS"; printf \'%s\\n\' "$INSPECTOR_VERSION"; exit 0 ;;',
    "  esac",
    "fi",
    'if [[ "$*" == *"view @mcpjam/inspector dist-tags.latest"* ]]; then',
    '  printf \'%s\\n\' "$NPM_LATEST"',
    "  exit 0",
    "fi",
    'if [[ "$1" == install ]]; then',
    '  if [[ "$NPM_INSTALL_RECOVERS" == yes && "$(<"$NPM_VIEW_COUNT")" == 2 ]]; then exit 0; fi',
    '  if [[ "$NPM_EXIT" != 0 ]]; then printf \'%s\\n\' "$NPM_INSTALL_ERROR" >&2; fi',
    '  exit "$NPM_EXIT"',
    "fi",
    'printf \'unexpected npm command: %s\\n\' "$*" >&2',
    "exit 43",
  ].join("\n");
  writeFileSync(npmExecutable, npmScript, "utf8");
  chmodSync(npmExecutable, 0o755);

  const dockerExecutable = join(binDir, "docker");
  const dockerScript = [
    "#!/usr/bin/env bash",
    'printf \'%s\\n\' "$*" >> "$DOCKER_CALLS"',
    'exit "$DOCKER_EXIT"',
  ].join("\n");
  writeFileSync(dockerExecutable, dockerScript, "utf8");
  chmodSync(dockerExecutable, 0o755);

  const timeoutExecutable = join(binDir, "timeout");
  const timeoutScript = [
    "#!/usr/bin/env bash",
    'printf \'%s\\n\' "$*" >> "$TIMEOUT_CALLS"',
    'if [[ "$IGNORE_TIMEOUT" == true ]]; then',
    '  while [[ "$1" == --* ]]; do shift; done',
    "  shift",
    '  exec "$@"',
    "fi",
    'if [[ -n "$NATIVE_TIMEOUT" ]]; then exec "$NATIVE_TIMEOUT" "$@"; fi',
    'exec "$NODE_EXECUTABLE" "$TIMEOUT_RUNNER" "$@"',
  ].join("\n");
  writeFileSync(timeoutExecutable, timeoutScript, "utf8");
  chmodSync(timeoutExecutable, 0o755);

  try {
    const result = spawnSync("bash", ["-e", "-c", run], {
      encoding: "utf8",
      timeout: 5000,
      env: {
        ...process.env,
        PATH: `${binDir}${delimiter}${process.env.PATH ?? ""}`,
        ...(portable ? { BASH_ENV: bashEnvPath } : {}),
        RUNNER_TEMP: runnerTemp,
        INSPECTOR_VERSION: "3.26.1",
        INSPECTOR_NPM_VISIBILITY_WAIT_SECONDS:
          verifyStep.env.INSPECTOR_NPM_VISIBILITY_WAIT_SECONDS,
        INSPECTOR_NPM_VISIBILITY_POLL_SECONDS:
          verifyStep.env.INSPECTOR_NPM_VISIBILITY_POLL_SECONDS,
        INSPECTOR_NPM_VISIBILITY_REQUEST_TIMEOUT_MS:
          verifyStep.env.INSPECTOR_NPM_VISIBILITY_REQUEST_TIMEOUT_MS,
        NPM_CALLS: npmCallsPath,
        DOCKER_CALLS: dockerCallsPath,
        TIMEOUT_CALLS: timeoutCallsPath,
        NATIVE_TIMEOUT: nativeTimeout,
        NODE_EXECUTABLE: process.execPath,
        TIMEOUT_RUNNER: timeoutRunnerPath,
        NPM_VIEW_COUNT: npmViewCountPath,
        NPM_VIEW_RESULT_1: "visible",
        NPM_VIEW_RESULT_2: "visible",
        NPM_VIEW_RESULT_3: "visible",
        NPM_LATEST: "3.25.0",
        NPM_VIEW_DELAY_SECONDS: "30",
        NPM_INSTALL_ERROR: "npm install failed",
        NPM_EXIT: "0",
        DOCKER_EXIT: "0",
        IGNORE_TIMEOUT: "false",
        ...overrides,
      },
    });
    if (result.error) throw result.error;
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
      timeoutCalls: readCalls(timeoutCallsPath),
      runnerTempContents: readdirSync(runnerTemp),
    };
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

const defaultGateEnv = {
  PUBLISH_ANY: "false",
  PUBLISH_INSPECTOR: "false",
  PUBLISH_PYTHON: "false",
  DESKTOP_ONLY: "false",
  PUBLISHED: "skipped",
  DOCKER_PUBLISHED: "skipped",
  PYTHON_PUBLISHED: "skipped",
  FINALIZED: "skipped",
};

test("shipped waits for the existing publish jobs and gates the install check", () => {
  assert.ok(shipped.needs.includes("publish-packages"));
  assert.ok(shipped.needs.includes("docker-publish"));
  assert.ok(shipped.needs.includes("publish-python"));
  assert.ok(shippedGate);
  assert.ok(verifyStep);
  assert.match(verifyStep.if, /publish_inspector/);
  assert.match(verifyStep.if, /publish-packages\.result == 'success'/);
  assert.match(verifyStep.if, /docker-publish\.result == 'success'/);
  assert.equal(shipped["timeout-minutes"], 30);
  assert.equal(verifyStep.env.INSPECTOR_NPM_VISIBILITY_WAIT_SECONDS, "900");
  assert.equal(verifyStep.env.INSPECTOR_NPM_VISIBILITY_POLL_SECONDS, "15");
  assert.equal(
    verifyStep.env.INSPECTOR_NPM_VISIBILITY_REQUEST_TIMEOUT_MS,
    "10000"
  );
  assert.equal(
    verifyStep.env.INSPECTOR_VERSION,
    "${{ needs.preflight.outputs.inspector_version }}"
  );
});

test("waits for and installs the exact version even when npm latest is older", () => {
  const result = executeRun(verifyStep.run, {
    NPM_VIEW_RESULT_1: "missing",
    NPM_VIEW_RESULT_2: "missing",
    INSPECTOR_NPM_VISIBILITY_POLL_SECONDS: "0",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.npmCalls[0],
    /^--fetch-retries=0 --fetch-timeout=8000 view @mcpjam\/inspector@3\.26\.1 version$/
  );
  assert.match(
    result.npmCalls[3],
    /^install --prefix \S+ --no-audit --no-fund @mcpjam\/inspector@3\.26\.1$/
  );
  assert.equal(result.npmCalls.filter((call) => call.includes(" view ")).length, 3);
  assert.doesNotMatch(result.npmCalls.join("\n"), /dist-tags\.latest|@latest/);
  assert.deepEqual(result.dockerCalls, [
    "pull mcpjam/mcp-inspector:v3.26.1",
  ]);
  assert.doesNotMatch(result.dockerCalls.join("\n"), /:latest/);
  assert.deepEqual(result.runnerTempContents, []);
});

test("retries an E404 absence until the exact version is visible", () => {
  const result = executeRun(verifyStep.run, {
    NPM_VIEW_RESULT_1: "not-found",
    NPM_VIEW_RESULT_2: "visible",
    INSPECTOR_NPM_VISIBILITY_POLL_SECONDS: "0",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.npmCalls.length, 3);
  assert.ok(result.npmCalls[0].endsWith("view @mcpjam/inspector@3.26.1 version"));
  assert.ok(result.npmCalls[2].startsWith("install --prefix "));
  assert.ok(
    result.npmCalls[2].endsWith(
      "--no-audit --no-fund @mcpjam/inspector@3.26.1"
    )
  );
  assert.deepEqual(result.dockerCalls, [
    "pull mcpjam/mcp-inspector:v3.26.1",
  ]);
  assert.deepEqual(result.runnerTempContents, []);
});

test("visibility expiry stops before install or Docker and cleans up", () => {
  const result = executeRun(verifyStep.run, {
    NPM_VIEW_RESULT_1: "missing",
    INSPECTOR_NPM_VISIBILITY_WAIT_SECONDS: "2",
    INSPECTOR_NPM_VISIBILITY_POLL_SECONDS: "1",
  });
  assert.notEqual(result.status, 0);
  assert.equal(result.npmCalls.length, 1);
  assert.match(result.npmCalls[0], /view @mcpjam\/inspector@3\.26\.1 version$/);
  assert.match(result.stderr, /ETARGET/);
  assert.deepEqual(result.dockerCalls, []);
  assert.deepEqual(result.runnerTempContents, []);
});

test("retries an outer process timeout while the deadline remains", () => {
  const result = executeRun(verifyStep.run, {
    NPM_VIEW_RESULT_1: "hang",
    NPM_VIEW_RESULT_2: "visible",
    INSPECTOR_NPM_VISIBILITY_WAIT_SECONDS: "5",
    INSPECTOR_NPM_VISIBILITY_POLL_SECONDS: "0",
    INSPECTOR_NPM_VISIBILITY_REQUEST_TIMEOUT_MS: "3000",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.npmCalls.length, 3);
  assert.match(result.timeoutCalls[0], /2\.000s npm .*--fetch-timeout=1000/);
  assert.ok(result.npmCalls[2].startsWith("install --prefix "));
  assert.deepEqual(result.dockerCalls, [
    "pull mcpjam/mcp-inspector:v3.26.1",
  ]);
  assert.deepEqual(result.runnerTempContents, []);
});

test("retries process timeout exit statuses while the deadline remains", () => {
  for (const status of [124, 137, 143]) {
    const result = executeRun(verifyStep.run, {
      NPM_VIEW_RESULT_1: `exit-${status}`,
      NPM_VIEW_RESULT_2: "visible",
      INSPECTOR_NPM_VISIBILITY_POLL_SECONDS: "0",
    });
    assert.equal(result.status, 0, `exit ${status}: ${result.stderr}`);
    assert.equal(result.npmCalls.length, 3);
    assert.ok(result.npmCalls[2].startsWith("install --prefix "));
    assert.deepEqual(result.dockerCalls, [
      "pull mcpjam/mcp-inspector:v3.26.1",
    ]);
  }
});

test("outer process timeout expiry stops before install or Docker", () => {
  const result = executeRun(verifyStep.run, {
    NPM_VIEW_RESULT_1: "hang",
    NPM_VIEW_RESULT_2: "hang",
    INSPECTOR_NPM_VISIBILITY_WAIT_SECONDS: "3",
    INSPECTOR_NPM_VISIBILITY_POLL_SECONDS: "0",
    INSPECTOR_NPM_VISIBILITY_REQUEST_TIMEOUT_MS: "2000",
  });
  assert.notEqual(result.status, 0);
  assert.ok(result.npmCalls.length >= 1 && result.npmCalls.length <= 2);
  assert.match(result.stdout, /was not visible on npm within 3s/);
  assert.deepEqual(result.dockerCalls, []);
  assert.deepEqual(result.runnerTempContents, []);
});

test("retries npm's own network timeout and gives it a shorter fetch bound", () => {
  const result = executeRun(
    verifyStep.run,
    {
      NPM_VIEW_RESULT_1: "fetch-timeout",
      NPM_VIEW_RESULT_2: "visible",
      INSPECTOR_NPM_VISIBILITY_POLL_SECONDS: "0",
    },
    { portable: true }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.npmCalls.length, 3);
  assert.match(result.npmCalls[0], /--fetch-timeout=8000 view /);
  assert.match(result.timeoutCalls[0], /9\.000s npm .*--fetch-timeout=8000/);
  assert.ok(result.npmCalls[2].startsWith("install --prefix "));
  assert.deepEqual(result.dockerCalls, [
    "pull mcpjam/mcp-inspector:v3.26.1",
  ]);
  assert.deepEqual(result.runnerTempContents, []);
});

test("npm's own network timeout expiry stops before install or Docker", () => {
  const result = executeRun(verifyStep.run, {
    NPM_VIEW_RESULT_1: "fetch-timeout",
    NPM_VIEW_RESULT_2: "fetch-timeout",
    NPM_VIEW_RESULT_3: "fetch-timeout",
    INSPECTOR_NPM_VISIBILITY_WAIT_SECONDS: "3",
    INSPECTOR_NPM_VISIBILITY_POLL_SECONDS: "1",
    INSPECTOR_NPM_VISIBILITY_REQUEST_TIMEOUT_MS: "2000",
  });
  assert.notEqual(result.status, 0);
  assert.ok(result.npmCalls.length >= 1 && result.npmCalls.length <= 2);
  assert.match(result.stderr, /network timeout at: local registry/);
  assert.deepEqual(result.dockerCalls, []);
  assert.deepEqual(result.runnerTempContents, []);
});

test("portable Bash and timeout fallback preserve the verification flow", () => {
  const result = executeRun(
    verifyStep.run,
    {
      NPM_VIEW_RESULT_1: "hang",
      NPM_VIEW_RESULT_2: "visible",
      INSPECTOR_NPM_VISIBILITY_WAIT_SECONDS: "5",
      INSPECTOR_NPM_VISIBILITY_POLL_SECONDS: "0",
      INSPECTOR_NPM_VISIBILITY_REQUEST_TIMEOUT_MS: "3000",
    },
    { portable: true }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.timeoutCalls[0], /2\.000s npm .*--fetch-timeout=1000/);
  assert.equal(result.npmCalls.length, 3);
  assert.deepEqual(result.dockerCalls, [
    "pull mcpjam/mcp-inspector:v3.26.1",
  ]);
});

test("a successful visibility response after the deadline cannot install", () => {
  const result = executeRun(verifyStep.run, {
    NPM_VIEW_RESULT_1: "late",
    NPM_VIEW_DELAY_SECONDS: "3",
    INSPECTOR_NPM_VISIBILITY_WAIT_SECONDS: "2",
    IGNORE_TIMEOUT: "true",
  });
  assert.notEqual(result.status, 0);
  assert.equal(result.npmCalls.length, 1);
  assert.match(result.stdout, /was not visible on npm within 2s/);
  assert.deepEqual(result.dockerCalls, []);
  assert.deepEqual(result.runnerTempContents, []);
});

test("non-absence npm visibility errors fail immediately", () => {
  const result = executeRun(verifyStep.run, { NPM_VIEW_RESULT_1: "error" });
  assert.notEqual(result.status, 0);
  assert.equal(result.npmCalls.length, 1);
  assert.match(result.stderr, /E401/);
  assert.deepEqual(result.dockerCalls, []);
  assert.deepEqual(result.runnerTempContents, []);
});

const missingArchive =
  "npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/@mcpjam/inspector/-/inspector-3.26.1.tgz - Not found";

test("a missing Inspector archive after visible metadata retries in a clean prefix", () => {
  const result = executeRun(verifyStep.run, {
    NPM_EXIT: "1",
    NPM_INSTALL_ERROR: missingArchive,
    NPM_INSTALL_RECOVERS: "yes",
    INSPECTOR_NPM_VISIBILITY_POLL_SECONDS: "0",
  });
  assert.equal(result.status, 0, result.stderr);
  const installs = result.npmCalls.filter((call) => call.startsWith("install "));
  assert.equal(installs.length, 2);
  assert.notEqual(installs[0].split(" ")[2], installs[1].split(" ")[2]);
  assert.deepEqual(result.dockerCalls, ["pull mcpjam/mcp-inspector:v3.26.1"]);
  assert.deepEqual(result.runnerTempContents, []);
});

test("a persistent archive 404 consumes the existing visibility budget", () => {
  const result = executeRun(verifyStep.run, {
    NPM_EXIT: "1",
    NPM_INSTALL_ERROR: missingArchive,
    INSPECTOR_NPM_VISIBILITY_WAIT_SECONDS: "2",
    INSPECTOR_NPM_VISIBILITY_POLL_SECONDS: "1",
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /not visible on npm within 2s/);
  assert.match(result.stderr, /E404/);
  assert.deepEqual(result.dockerCalls, []);
  assert.deepEqual(result.runnerTempContents, []);
});

test("other tarball 404s fail immediately", () => {
  const result = executeRun(verifyStep.run, {
    NPM_EXIT: "37",
    NPM_INSTALL_ERROR: missingArchive.replace(
      "inspector-3.26.1",
      "inspector-3.26.0"
    ),
  });
  assert.equal(result.status, 37);
  assert.equal(result.npmCalls.length, 2);
  assert.deepEqual(result.dockerCalls, []);
  assert.deepEqual(result.runnerTempContents, []);
});

test("an npm install or integrity failure stops before Docker and cleans up", () => {
  const result = executeRun(verifyStep.run, {
    NPM_EXIT: "37",
    NPM_INSTALL_ERROR: "npm error code EINTEGRITY",
  });
  assert.notEqual(result.status, 0);
  assert.equal(result.npmCalls.length, 2);
  assert.match(result.npmCalls[1], /^install /);
  assert.match(result.stderr, /EINTEGRITY/);
  assert.deepEqual(result.dockerCalls, []);
  assert.deepEqual(result.runnerTempContents, []);
});

test("a Docker pull failure fails the artifact check and cleans the temp directory", () => {
  const result = executeRun(verifyStep.run, { DOCKER_EXIT: "41" });
  assert.notEqual(result.status, 0);
  assert.equal(result.npmCalls.length, 2);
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

test("Python publish failure blocks Python releases only", () => {
  const python = executeRun(shippedGate.run, {
    ...defaultGateEnv,
    PUBLISH_PYTHON: "true",
    PYTHON_PUBLISHED: "failure",
  });
  assert.notEqual(python.status, 0);

  const nonPython = executeRun(shippedGate.run, {
    ...defaultGateEnv,
    PYTHON_PUBLISHED: "failure",
  });
  assert.equal(nonPython.status, 0, nonPython.stderr);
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
