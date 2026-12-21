/**
 * The engine a suite file run from Python runs on: the app's, when
 * `@mcpjam/eval-engine` (or `@mcpjam/inspector`, which carries it) is
 * installed where the run starts, as `mcpjam test` runs it; else the SDK's
 * own runner, with a warning that says why.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SDK_RUNNER_WARNING,
  loadDriverEvalEngine,
} from "../../src/driver/app-engine.js";
import { connectDriver } from "./harness.js";
import { servePolicyTargetFixture } from "../support/policy-target-fixture.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mcpjam-engine-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** An engine module double: every iteration passes, and it says it ran. */
const ENGINE = (version: number) => `
export const EVAL_ENGINE_CONTRACT_VERSION = ${version};
export const runSuiteFileCase = async (input) => ({
  iterations: Array.from({ length: input.testCase.iterations }, (_, index) => ({
    iterationNumber: index + 1, status: "completed", passed: true, toolCalls: [],
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }, durationMs: 1,
  })),
  limits: { maxStepsPerTurn: 20, iterationTimeoutMs: 600000 },
});
`;

/** The engine as a package installs it: its own, or the Inspector's copy. */
async function install(at: string, version = 1, from: "eval-engine" | "inspector" = "eval-engine"): Promise<string> {
  const packageDir = join(at, "node_modules", "@mcpjam", from);
  const engineDir = from === "eval-engine" ? join(packageDir, "dist") : join(packageDir, "dist", "server");
  await mkdir(engineDir, { recursive: true });
  await writeFile(join(engineDir, "eval-engine.js"), ENGINE(version));
  await writeFile(join(packageDir, "package.json"), '{"type":"module"}');
  return join(engineDir, "eval-engine.js");
}

describe("the Python driver's engine", () => {
  it.each(["eval-engine", "inspector"] as const)(
    "is the app's when @mcpjam/%s is installed for the run's directory",
    async (from) => {
      await install(dir, 1, from);
      const nested = join(dir, "suites", "nightly");
      await mkdir(nested, { recursive: true });
      const engine = await loadDriverEvalEngine({}, nested);
      expect(engine.warning).toBeUndefined();
      expect(typeof engine.runtime.caseEngine).toBe("function");
    }
  );

  it("prefers the engine's own package to the Inspector's copy", async () => {
    await install(dir, 1, "eval-engine");
    await install(dir, 99, "inspector");
    await expect(loadDriverEvalEngine({}, dir)).resolves.toMatchObject({ runtime: { caseEngine: expect.any(Function) } });
  });

  it("is the SDK's own runner otherwise, with a warning, or on purpose without one", async () => {
    expect(await loadDriverEvalEngine({}, dir)).toEqual({ runtime: {}, warning: SDK_RUNNER_WARNING });
    await install(dir);
    expect(await loadDriverEvalEngine({ MCPJAM_EVAL_ENGINE: "sdk" }, dir)).toEqual({ runtime: {} });
  });

  it("loads the engine a path names, and refuses one that speaks another contract", async () => {
    const other = await mkdtemp(join(tmpdir(), "mcpjam-engine-other-"));
    try {
      const file = await install(other, 99);
      await expect(loadDriverEvalEngine({ MCPJAM_EVAL_ENGINE: file }, dir)).rejects.toThrow(
        /speaks contract 99/
      );
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  it("runs functions.runSuiteFile on the engine and says so in the report", async () => {
    const file = await install(dir);
    process.env.MCPJAM_EVAL_ENGINE = file;
    const session = connectDriver();
    const fixture = await servePolicyTargetFixture();
    try {
      await session.hello();
      const result = (await session.call("functions.runSuiteFile", {
        sourceText: `schemaVersion: "2"
mode: agentWorkflow
reportingMode: standard
suite:
  id: s_driver_engine
  name: driver engine
target:
  servers:
    - name: notes
defaults:
  judge:
    enabled: false
  model: anthropic/claude-haiku-4.5
  iterations: 1
  passThreshold: 1
  validity: {}
cases:
  - id: c1
    title: one case
    steps:
      - id: s1
        kind: prompt
        prompt: hello
`,
        options: {
          servers: { notes: { config: { url: fixture.url } } },
          inference: { mode: "byok", providerKeys: { anthropic: "sk-ant-test" } },
        },
      })) as { report: { data: { metadata: { execution: { runner?: string } } } }; warnings: string[] };
      expect(result.report.data.metadata.execution.runner).toBe("mcpjam-app");
      expect(result.warnings).not.toContain(SDK_RUNNER_WARNING);
    } finally {
      process.env.MCPJAM_EVAL_ENGINE = "sdk";
      session.close();
      await fixture.close();
    }
  });
});
