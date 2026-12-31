import assert from "node:assert/strict";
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

export const launch = "Sync the suite file and run it";

// Run the workflow's shell against a local CLI double. Never inherit CI secrets.
export function run({
  event = "schedule",
  suite = "",
  code,
  error,
  result,
  stderr,
  stdout,
  key = "synthetic-credential",
}) {
  const dir = mkdtempSync(join(tmpdir(), "dogfood-"));
  try {
    const output = join(dir, "output");
    const shell = spawnSync(
      "bash",
      [
        "-ec",
        `
      npx() {
        [[ "$MCPJAM_API_KEY" == "$EXPECTED_KEY" ]] || return 99
        echo "args=$*" >> "$GITHUB_OUTPUT"
        echo "$ERROR_JSON" >&2
        echo "$RESULT_JSON"
        return "$EXIT_CODE"
      }
      ${script(launch)}
    `,
      ],
      {
        cwd: dir,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          RUNNER_TEMP: dir,
          GITHUB_OUTPUT: output,
          GITHUB_WORKSPACE: dir,
          GITHUB_EVENT_NAME: event,
          SUITE_FILE: suite,
          MCPJAM_API_KEY: key,
          EXPECTED_KEY: key,
          MCPJAM_PROJECT: "chosen",
          DEFAULT_SUITE_FILE: source.match(/DEFAULT_SUITE_FILE: (\S+)/)[1],
          PRODUCTION_SUITE_FILE: source.match(
            /PRODUCTION_SUITE_FILE: (\S+)/,
          )[1],
          CLI_VERSION: source.match(/CLI_VERSION: (\S+)/)[1],
          ERROR_JSON: stderr ?? JSON.stringify(error ? { error } : {}),
          RESULT_JSON: stdout ?? JSON.stringify(result ?? {}),
          EXIT_CODE: String(code),
        },
      },
    );
    assert.equal(shell.status, 0, shell.stderr);
    const outputs = readFileSync(output, "utf8");
    assert.equal(outputs.match(/^args=/gm)?.length, 1);
    assert.match(outputs, new RegExp(`^code=${code}$`, "m"));
    const reason = outputs.match(/^reason=(.*)$/m)?.[1] ?? "";
    const summary = spawnSync(
      "bash",
      [
        "-ec",
        script("Decide the verdict") +
          '\nVERDICT="$verdict"\n' +
          script("Summarize"),
      ],
      {
        env: {
          RUN_CODE: String(code),
          REASON: reason,
          RUN_ID: outputs.match(/^run_id=(.*)$/m)?.[1] ?? "",
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: join(dir, "summary"),
        },
        encoding: "utf8",
      },
    );
    assert.equal(summary.status, 0, summary.stderr);
    const verdict = readFileSync(output, "utf8").match(/^verdict=(.+)$/m)[1];
    // This helper exercises launch and summary without a gate result.
    assert.equal(verdict, "no-verdict");
    return {
      outputs,
      logs: shell.stdout + shell.stderr,
      summary: readFileSync(join(dir, "summary"), "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
