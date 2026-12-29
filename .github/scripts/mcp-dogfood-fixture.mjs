import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const workflow = (name) =>
  readFileSync(new URL(`../workflows/${name}.yml`, import.meta.url), "utf8");
export const source = workflow("mcp-dogfood-evals");
export const step = (name) =>
  source.split(`      - name: ${name}\n`)[1].split("\n      - ")[0];
export const script = (name) => step(name).split("        run: |\n")[1];

export const runIds = ["run1", ""];
export const runCodes = ["0", "1", "2", "3", "4", "5", "127", ""];
export const gateCodes = ["", "0", "1", "2", "3", "127"];

// The final step receives only the verdict written to GITHUB_OUTPUT.
export function runVerdict(RUN_ID, RUN_CODE, GATE_CODE) {
  const dir = mkdtempSync(join(tmpdir(), "dogfood-verdict-"));
  try {
    const output = join(dir, "output");
    const decide = spawnSync("bash", ["-ec", script("Decide the verdict")], {
      env: { RUN_ID, RUN_CODE, GATE_CODE, GITHUB_OUTPUT: output },
      encoding: "utf8",
    });
    if (decide.status !== 0) throw new Error("Verdict step did not finish");
    const verdict = readFileSync(output, "utf8").match(/^verdict=(.+)$/m)?.[1];
    if (!verdict || decide.stdout.match(/^Verdict: (.+)$/m)?.[1] !== verdict)
      throw new Error("Verdict output and summary disagree");
    const finish = spawnSync(
      "bash",
      ["-ec", script("Fail unless the verdict is a pass")],
      { env: { VERDICT: verdict }, encoding: "utf8" },
    );
    return { verdict, status: finish.status };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
