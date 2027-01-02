// Run the property against one in-memory fault at a time. Only a failed
// assertion in the named test counts. Build errors and timeouts fail this check.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const probes = [
  [
    "accept older engines",
    "engine.EVAL_ENGINE_CONTRACT_VERSION !==",
    "engine.EVAL_ENGINE_CONTRACT_VERSION >",
  ],
  [
    "accept newer engines",
    "engine.EVAL_ENGINE_CONTRACT_VERSION !==",
    "engine.EVAL_ENGINE_CONTRACT_VERSION <",
  ],
  [
    "accept missing export",
    'typeof engine.runSuiteFileCase !== "function"',
    "false",
  ],
  [
    "refuse a compatible engine",
    "return engine.runSuiteFileCase;",
    "return undefined;",
  ],
  ["misreport a missing engine as success", "LOCAL_TEST_EXIT.setup", "0"],
  [
    "load twice",
    "engine = await load();",
    "await load(); engine = await load();",
  ],
];

async function run([label, before, after]) {
  let applied = false;
  const result = await build({
    absWorkingDir: root,
    entryPoints: ["tests/app-eval-engine.test.ts"],
    platform: "node",
    format: "esm",
    bundle: true,
    external: ["#eval-engine", "@mcpjam/sdk"],
    write: false,
    plugins: [
      {
        name: "engine-mutation",
        setup(builder) {
          builder.onLoad({ filter: /[\\/]app-eval-engine\.ts$/ }, ({ path }) => {
            const original = readFileSync(path, "utf8");
            if (!before) return;
            assert.ok(
              original.includes(before),
              `Missing mutation anchor for ${label}`
            );
            applied = true;
            return { contents: original.replace(before, after), loader: "ts" };
          });
        },
      },
    ],
  });
  const child = spawnSync(
    process.execPath,
    ["--input-type=module", "--test-reporter=tap"],
    {
      input: result.outputFiles[0].text,
      cwd: root,
      encoding: "utf8",
      timeout: 30_000,
      env: { ...process.env, MCPJAM_TELEMETRY_DISABLED: "1" },
    }
  );
  if (child.error) throw child.error;
  const output = child.stdout + child.stderr;
  if (!before) {
    assert.equal(child.status, 0, output);
    assert.match(output, /# pass 1/);
    return;
  }
  assert.ok(applied);
  assert.equal(child.status, 1, `Survived: ${label}\n${output}`);
  assert.match(output, /not ok 1 - only a callable engine/, output);
  assert.match(
    output,
    /AssertionError|ERR_ASSERTION|Missing expected rejection/,
    output
  );
  console.log(`Caught: ${label}`);
}

await run(["unmodified"]);
for (const probe of probes) await run(probe);
