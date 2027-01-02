import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runLocalTestSmoke } from "./support/local-test-smoke.mjs";
import { checkInspectorStartup } from "./support/packed-inspector.js";

const cli = fileURLToPath(new URL("../", import.meta.url));

test("a standalone offline CLI install can grade suites without Inspector", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mcpjam-cli-package-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    ...process.env,
    npm_config_cache: join(dir, "cache"),
    npm_config_offline: "true",
    MCPJAM_TELEMETRY_DISABLED: "1",
    MCPJAM_NO_UPDATE_CHECK: "1",
  };
  const npm = (...args: string[]) => {
    const script = process.env.npm_execpath;
    return execFileSync(
      script ? process.execPath : "npm",
      script ? [script, ...args] : args,
      {
        cwd: dir,
        env,
        encoding: "utf8",
        timeout: 60_000,
      }
    );
  };
  const [packed] = JSON.parse(npm("pack", cli, "--ignore-scripts", "--json"));
  const verify = (integrity: string) =>
    spawnSync(process.execPath, ["scripts/verify-release.mjs"], {
      cwd: cli,
      env: { ...env, MCPJAM_CLI_INTEGRITY: integrity },
      encoding: "utf8",
      timeout: 60_000,
    });
  const verified = verify(packed.integrity);
  assert.equal(verified.status, 0, verified.stderr);
  assert.match(verify("").stderr, /Missing packed CLI smoke test integrity/);
  assert.match(verify("wrong").stderr, /CLI contents changed/);
  const paths = packed.files.map((file: { path: string }) => file.path);
  assert.ok(paths.includes("dist/report-app.html"));
  assert.ok(paths.includes("dist/THIRD-PARTY-NOTICES.txt"));
  assert.ok(!paths.some((path: string) => path.endsWith(".zip")));
  // 7.10.0 pulled 208 MB of archives and 846 MB unpacked on Linux x64.
  // Limit both, and guard against hiding more bytes behind dependencies.
  assert.ok(
    packed.size <= 12_000_000,
    `Compressed CLI grew to ${packed.size} bytes`
  );
  assert.ok(
    packed.unpackedSize <= 48_000_000,
    `Unpacked CLI grew to ${packed.unpackedSize} bytes`
  );
  npm(
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "./" + packed.filename
  );
  const root = join(dir, "node_modules", "@mcpjam", "cli");
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  for (const field of [
    "dependencies",
    "optionalDependencies",
    "peerDependencies",
  ]) {
    assert.deepEqual(Object.keys(pkg[field] ?? {}), [], field);
  }
  const cliEntry = join(root, pkg.bin.mcpjam);
  await checkInspectorStartup(cliEntry, dir);
  const workDir = join(dir, "project");
  const { full } = await runLocalTestSmoke({
    cliEntry,
    // Only the target server needs the MCP SDK. It runs in a separate process.
    fixturePath: join(cli, "tests/fixtures/policy-target-server.mjs"),
    workDir,
  });

  const { execution } = JSON.parse(full.stdout).metadata;
  assert.equal(execution.runner, "mcpjam-app");
  assert.equal(execution.settings.maxSteps, 20);
  assert.equal(execution.settings.iterationTimeoutMs, 600_000);
  assert.equal(execution.settings.temperature, 0.7);

  // A missing engine must leave unrelated commands usable and fail tests
  // with a setup error, before credentials or any provider are consulted.
  const engine = join(root, pkg.imports["#eval-engine"]);
  renameSync(engine, engine + ".missing");
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [cliEntry, ...args], {
      cwd: workDir,
      encoding: "utf8",
      timeout: 15_000,
      env: {
        PATH: process.env.PATH,
        HOME: workDir,
        CI: "true",
        MCPJAM_TELEMETRY_DISABLED: "1",
      },
    });
  const help = run("apps", "conformance", "--help");
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /apps conformance/);
  const damaged = run("--format", "json", "test", ".mcpjam/evals/example.yaml");
  assert.equal(damaged.status, 4, damaged.stderr);
  assert.match(damaged.stdout + damaged.stderr, /EVAL_ENGINE_UNAVAILABLE/);
  writeFileSync(
    engine,
    "export const EVAL_ENGINE_CONTRACT_VERSION = -1; export function runSuiteFileCase() { throw Error('ran case'); }"
  );
  const mismatch = run("--format", "json", "test", ".mcpjam/evals/example.yaml");
  assert.equal(mismatch.status, 4, mismatch.stderr);
  assert.match(mismatch.stdout + mismatch.stderr, /EVAL_ENGINE_MISMATCH/);
});
