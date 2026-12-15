/**
 * Golden fixtures shared by the TypeScript and Python suites: recorded inputs
 * with the engine's output for each. The TS test checks the fixture against
 * the engine; the Python test (`python/tests/golden.py`) checks its
 * Python-native code against the same file, so a port that drifts fails.
 *
 * `MCPJAM_UPDATE_GOLDEN=1` rewrites a fixture's outputs from the engine.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface GoldenCase<Input, Output> {
  name: string;
  input: Input;
  output: Output;
}

export interface GoldenFixture<Input, Output> {
  /** What produced `output`, for the Python side's failure messages. */
  source: string;
  /** Arguments every case is probed with (tool names, for example). */
  probes?: string[];
  cases: GoldenCase<Input, Output>[];
}

const here = dirname(fileURLToPath(import.meta.url));

export function goldenPath(name: string): string {
  return join(here, `${name}.json`);
}

export function readGolden<Input, Output>(
  name: string
): GoldenFixture<Input, Output> {
  return JSON.parse(readFileSync(goldenPath(name), "utf8")) as GoldenFixture<
    Input,
    Output
  >;
}

/**
 * Returns each case with the engine's actual output. With
 * `MCPJAM_UPDATE_GOLDEN=1`, also writes those outputs back to the fixture.
 */
export function checkGolden<Input, Output>(
  name: string,
  run: (input: Input) => Output
): { name: string; expected: Output; actual: Output }[] {
  const fixture = readGolden<Input, Output>(name);
  const results = fixture.cases.map((entry) => ({
    name: entry.name,
    expected: entry.output,
    actual: run(entry.input),
  }));
  if (process.env.MCPJAM_UPDATE_GOLDEN === "1") {
    const updated: GoldenFixture<Input, Output> = {
      ...fixture,
      cases: fixture.cases.map((entry, index) => ({
        ...entry,
        output: results[index].actual,
      })),
    };
    writeFileSync(goldenPath(name), `${JSON.stringify(updated, null, 2)}\n`);
  }
  return results;
}
