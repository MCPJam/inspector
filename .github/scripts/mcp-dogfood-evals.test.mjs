import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const workflow = (name) =>
  readFileSync(new URL(`../workflows/${name}.yml`, import.meta.url), "utf8");
const source = workflow("mcp-dogfood-evals");
const step = (name) =>
  source.split(`      - name: ${name}\n`)[1].split("\n      - ")[0];
const script = (name) => step(name).split("        run: |\n")[1];
const launch = "Sync the suite file and run it";
const requireKey = "Require the API key";
const gate = "Gate the run and write JUnit";

test("only the dogfood credential reaches both the launch and the gate", () => {
  for (const name of [requireKey, launch, gate]) {
    assert.match(
      step(name),
      /MCPJAM_API_KEY: \$\{\{ secrets\.MCPJAM_DOGFOOD_API_KEY \}\}$/m,
    );
  }
  assert.doesNotMatch(source, /secrets\.MCPJAM_API_KEY/);
  assert.match(
    workflow("evals-action-smoke"),
    /api-key: \$\{\{ secrets\.MCPJAM_API_KEY \}\}/,
  );
  const missing = spawnSync("bash", ["-ec", script(requireKey)], {
    env: {},
    encoding: "utf8",
  });
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /MCPJAM_DOGFOOD_API_KEY/);
});

// Run the workflow's shell against a local CLI double. Never inherit CI secrets.
function run({
  event = "schedule",
  suite = "",
  code,
  error,
  result,
  stderr,
  stdout,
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
          MCPJAM_PROJECT: "chosen",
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

test("a nightly project miss hides other projects and preserves the exit code", () => {
  const { outputs, logs, summary } = run({
    code: 2,
    error: {
      code: "NOT_FOUND",
      message: 'Project "chosen" was not found. Available projects: unrelated',
    },
  });
  assert.match(
    outputs,
    /--file \S+\/mcpjam-mcp-production\.yaml --project chosen/,
  );
  assert.match(outputs, /^reason=project$/m);
  assert.doesNotMatch(logs + outputs + summary, /unrelated/);
  assert.match(summary, /project access for MCPJAM_DOGFOOD_API_KEY/);
});

test("the promotion gate inherits secrets and runs staging with the same CLI", () => {
  const caller = workflow("deploy-mcp-prod")
    .split("  eval-gate:\n")[1]
    .split("\n  deploy:")[0];
  assert.match(caller, /uses: .\/\.github\/workflows\/mcp-dogfood-evals.yml/);
  assert.match(caller, /secrets: inherit/);
  const suite = caller.match(/suite_file: (\S+)/)[1];
  const { outputs } = run({
    event: "workflow_dispatch",
    suite,
    code: 4,
    error: { code: "FORBIDDEN", details: { reason: "PLATFORM_FEE_REQUIRED" } },
  });
  assert.match(
    outputs,
    /@mcpjam\/cli@5\.16\.1 cloud eval run --file \S+\/mcpjam-mcp\.yaml/,
  );
  assert.match(outputs, /^reason=credits$/m);
});

test("legacy fee refusals report the recovery step without quoting the command", () => {
  const { summary } = run({
    code: 4,
    error: {
      code: "INTERNAL_ERROR",
      message:
        "This work requires platform credits. Add credits or contact your organization administrator.\nRetry this launch with --idempotency-key example.",
    },
  });
  assert.match(summary, /credit balance before retrying/);
  assert.doesNotMatch(summary, /idempotency-key/);
});

test("credit exhaustion after launch preserves the run handle", () => {
  const { outputs } = run({
    code: 5,
    result: {
      launch: { targets: [{ runId: "run1" }] },
      runs: [
        {
          id: "run1",
          result: "inconclusive",
          notes:
            "Out of MCPJam credits. Completed results are saved; remaining iterations were skipped.",
        },
      ],
    },
  });
  assert.match(outputs, /^run_id=run1$/m);
  assert.match(outputs, /^reason=credits$/m);
});

test("a missing server or a measured failure never implies project or billing trouble", () => {
  for (const code of [1, 2]) {
    const { outputs } = run({
      code,
      error: { code: "NOT_FOUND", message: "Server not found" },
    });
    assert.doesNotMatch(outputs, /^reason=(project|credits)$/m);
  }
});

test("unexpected CLI output never reaches the summary or logs", () => {
  for (const fixture of [
    { code: 4, stderr: "unrelated project", stdout: "unrelated result" },
    { code: 2, error: { code: "NOT_FOUND", message: "unrelated error" } },
    {
      code: 5,
      result: { launch: { targets: [{ runId: "unrelated details\nmore" }] } },
    },
    {
      code: 0,
      result: {
        launch: { targets: [{ runId: "run1" }] },
        notes: "unrelated notes",
      },
    },
  ]) {
    const { logs, outputs, summary } = run(fixture);
    assert.doesNotMatch(logs + outputs + summary, /unrelated/);
    assert.match(summary, fixture.code === 0 ? /Run: passed/ : /no-verdict/);
  }
});

test("the gate writes only the exit status to logs and retains its report option", () => {
  const shell = spawnSync(
    "bash",
    [
      "-ec",
      `
    npx() {
      echo "unrelated result"
      echo "unrelated error" >&2
      [[ "$*" == *"--min-pass-rate-percent 80 --reporter junit-xml --out /gate.xml"* ]] || return 9
      return 3
    }
    ${script(gate)}
  `,
    ],
    { env: { GITHUB_OUTPUT: "/dev/null" }, encoding: "utf8" },
  );
  assert.equal(shell.status, 0);
  assert.equal(shell.stdout.trim(), "Gate exited 3");
  assert.equal(shell.stderr, "");
});

test("missing or rejected run IDs cannot pass on a successful CLI exit", () => {
  for (const runId of [
    undefined,
    42,
    "invalid id",
    "x".repeat(129),
    "run1\n",
  ]) {
    const { outputs, summary } = run({
      code: 0,
      result: { launch: { targets: [{ runId }] } },
    });
    assert.match(outputs, /^run_id=$/m);
    assert.match(summary, /no-verdict/);
  }
});

test("promotion requires a measured run with an ID and explicit gate approval", () => {
  const decide = "Decide the verdict";
  const finish = script("Fail unless the verdict is a pass");
  const failures = [];
  for (const RUN_ID of ["run1", ""]) {
    for (const RUN_CODE of ["0", "1", "2", "3", "4", "5", "127", ""]) {
      for (const GATE_CODE of ["", "0", "1", "2", "3", "127"]) {
        let expected = RUN_CODE ? "no-verdict" : "not-run";
        if (RUN_ID && ["0", "1"].includes(RUN_CODE)) {
          if (GATE_CODE === "0") expected = "pass";
          if (GATE_CODE === "1") expected = "fail";
        }
        const shell = spawnSync(
          "bash",
          ["-ec", script(decide) + '\nVERDICT="$verdict"\n' + finish],
          {
            env: { RUN_ID, RUN_CODE, GATE_CODE, GITHUB_OUTPUT: "/dev/null" },
            encoding: "utf8",
          },
        );
        const verdict = shell.stdout.match(/^Verdict: (.+)$/m)?.[1];
        if (
          verdict !== expected ||
          shell.status !== (expected === "pass" ? 0 : 1)
        ) {
          failures.push({
            RUN_ID,
            RUN_CODE,
            GATE_CODE,
            expected,
            verdict,
            status: shell.status,
          });
        }
      }
    }
  }
  assert.deepEqual(failures, []);
  assert.match(step(decide), /RUN_ID: \$\{\{ steps\.run\.outputs\.run_id \}\}/);
});

test("recovery text can precede the credit stop, but budget and wallet stops stay distinct", () => {
  const credit = "Out of MCPJam credits.";
  for (const [cause, id] of [
    [credit, "run1"],
    [credit, "other"],
    ["This organization's spend budget is reached.", "run1"],
    ["This organization's MCPJam wallet is locked.", "run1"],
  ]) {
    const notes = `Check with the owner. ${cause} Completed results are saved; remaining iterations were skipped.`;
    const { outputs, summary } = run({
      code: 5,
      result: {
        launch: { targets: [{ runId: "run1" }] },
        runs: [{ id, result: "inconclusive", notes }],
      },
    });
    assert.equal(
      /^reason=credits$/m.test(outputs),
      cause === credit && id === "run1",
    );
    assert.doesNotMatch(summary, /Check with the owner/);
  }
});

test("an npx exit without a valid run ID has no measured result", () => {
  for (const code of [0, 1]) {
    const { summary } = run({ code, stderr: "npx setup" });
    assert.doesNotMatch(summary, /measured eval failure|Run: passed/);
  }
});
