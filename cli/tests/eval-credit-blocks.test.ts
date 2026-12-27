/**
 * Credit blocks on a fan-out: every target MCPJam credits refused or stopped
 * gets its own resume command, the one step is printed once, and the exit code
 * is 6 unless something else failed.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { CreditRecovery } from "@mcpjam/sdk/contract";
import type { PlatformEvalRun, RunEvalSuiteResult } from "@mcpjam/sdk/platform";
import {
  creditBlocksJsonFields,
  launchCreditExitCode,
  readRunCreditStops,
  receiptWithoutRepeatResumes,
  refusedLaunchCreditBlock,
  refusedTargetCreditBlocks,
  stoppedRunCreditBlock,
  writeCreditBlocks,
  type CreditBlock,
} from "../src/lib/eval-credit-blocks.js";

const RECOVERY: CreditRecovery = {
  version: 1,
  reason: "allowance_exhausted",
  action: "upgrade_plan",
  actor: "caller",
  url: "https://app.mcpjam.com/billing",
  plan: "pro",
};

function receipt(
  targets: RunEvalSuiteResult["targets"],
  extra: Partial<RunEvalSuiteResult> = {},
): RunEvalSuiteResult {
  const failedCount = targets.filter((t) => t.status === "failed").length;
  return {
    project: { id: "p1", name: "Acme", organizationId: "o1" },
    suite: { id: "s1", name: "Smoke" },
    outcome: failedCount === targets.length ? "failed" : "partial",
    startedCount: targets.length - failedCount,
    failedCount,
    targets,
    ...extra,
  };
}

function stoppedRun(id: string, envId: string): PlatformEvalRun {
  const run: Partial<PlatformEvalRun> = {
    id,
    suiteId: "s1",
    status: "failed",
    result: null,
    environment: { id: envId, name: "Prod", revision: 2 },
  };
  return run as PlatformEvalRun;
}

function capture(): { text: () => string; write: (chunk: string) => boolean } {
  let out = "";
  return {
    text: () => out,
    write: (chunk: string) => {
      out += chunk;
      return true;
    },
  };
}

test("refused targets share one replay of the receipt's targets under its group key", () => {
  const blocks = refusedTargetCreditBlocks(
    receipt(
      [
        {
          status: "started",
          runId: "run_1",
          runStatus: "running",
          environment: { id: "env_stg", name: "Staging", revision: 1 },
        },
        {
          status: "failed",
          environment: { id: "env_prod", name: "Prod", revision: null },
          error: { code: "FORBIDDEN", message: "Out", recovery: RECOVERY },
        },
      ],
      { idempotencyKey: "k1" },
    ),
    { file: "suite.json", allTargets: true, iterations: 2, wait: true },
  );
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]!.target, "Prod (env_prod)");
  assert.equal(
    blocks[0]!.resumeCommand,
    "mcpjam cloud eval run --suite s1 --project p1 --environment env_stg --environment env_prod --iterations 2 --wait --idempotency-key k1 --resume",
  );
});

test("a --file - fan-out replays on its suite with the receipt's targets", () => {
  const blocks = refusedTargetCreditBlocks(
    receipt(
      [
        {
          status: "started",
          runId: "run_1",
          runStatus: "running",
          host: { id: "h1", name: "Claude" },
        },
        {
          status: "failed",
          host: { id: "h2", name: "GPT" },
          error: { code: "FORBIDDEN", message: "Out", recovery: RECOVERY },
        },
        {
          status: "failed",
          host: { id: "h3", name: "Gemini" },
          error: { code: "FORBIDDEN", message: "Out", recovery: RECOVERY },
        },
      ],
      { idempotencyKey: "minted" },
    ),
    { file: "-" },
  );
  assert.equal(blocks.length, 2);
  const command =
    "mcpjam cloud eval run --suite s1 --project p1 --client h1 --client h2 --client h3 --idempotency-key minted --resume";
  assert.deepEqual(
    blocks.map((block) => block.resumeCommand),
    [command, command],
  );
  const out = capture();
  writeCreditBlocks("human", blocks, false, out);
  assert.equal(
    out.text(),
    [
      "Recovery: Upgrade to Pro to keep going: https://app.mcpjam.com/billing",
      `Resume: ${command}`,
      "",
    ].join("\n"),
  );
});

test("a composed fan-out replays its compose flags, not the receipt's ids", () => {
  const blocks = refusedTargetCreditBlocks(
    receipt(
      [
        {
          status: "failed",
          environment: { id: "env_composed", name: "Composed", revision: 1 },
          error: { code: "FORBIDDEN", message: "Out", recovery: RECOVERY },
        },
      ],
      { idempotencyKey: "k1" },
    ),
    { suite: "Smoke", composeClient: "claude-code" },
  );
  assert.equal(
    blocks[0]!.resumeCommand,
    "mcpjam cloud eval run --suite s1 --project p1 --compose-client claude-code --idempotency-key k1 --resume",
  );
});

test("under --resume a refused target's own resume call is dropped", () => {
  const result = receipt([
    {
      status: "failed",
      host: { id: "h1", name: "GPT" },
      error: { code: "FORBIDDEN", message: "Out", recovery: RECOVERY },
      resume: {
        tool: "run_eval_suite",
        arguments: { project: "p1", suite: "s1" },
      },
    },
  ]);
  assert.equal(receiptWithoutRepeatResumes(result, false), result);
  const [target] = receiptWithoutRepeatResumes(result, true).targets;
  assert.equal(target!.status, "failed");
  assert.equal("resume" in target!, false);
});

test("a stopped run too large to resume offers no command and says why", () => {
  const run = {
    ...stoppedRun("run_1", "env_1"),
    resumeRefusal: { reason: "RESUME_SOURCE_TOO_LARGE" },
  };
  const block = stoppedRunCreditBlock({ run, recovery: RECOVERY }, {});
  assert.equal(block.resumeCommand, undefined);
  assert.equal(block.resumeArgv, undefined);
  assert.equal(block.resumeWithheld?.reason, "RESUME_SOURCE_TOO_LARGE");
  const out = capture();
  writeCreditBlocks("json", [block], false, out);
  assert.equal(out.text(), "");
  writeCreditBlocks("human", [block], false, out);
  assert.match(out.text(), /Recovery:/);
  assert.match(out.text(), /Can't resume run run_1: .*smaller run/);
  assert.doesNotMatch(out.text(), /Resume:/);
});

test("a stopped run whose resume selection is empty has nothing to resume", () => {
  const run = stoppedRun("run_1", "env_1");
  const blockFor = (run: PlatformEvalRun) =>
    stoppedRunCreditBlock({ run, recovery: RECOVERY }, {});
  assert.ok(blockFor(run).resumeCommand);
  const empty = blockFor({
    ...run,
    resumeSelection: { caseIds: [], totalCaseCount: 3 },
  });
  assert.equal(empty.resumeCommand, undefined);
  assert.equal(empty.resumeWithheld?.reason, "RESUME_NOTHING_TO_RESUME");
  assert.ok(
    blockFor({
      ...run,
      resumeSelection: { caseIds: ["c1"], totalCaseCount: 3 },
    }).resumeCommand
  );
});

test("a refused solo --file - launch names its suite, or says to pipe again", () => {
  const known = refusedLaunchCreditBlock(
    { idempotencyKey: "k1", suiteId: "suite_7" },
    RECOVERY,
    { file: "-" },
  );
  assert.equal(
    known.resumeCommand,
    "mcpjam cloud eval run --suite suite_7 --idempotency-key k1 --resume",
  );
  assert.equal(known.pipeAgain, undefined);
  const unknown = refusedLaunchCreditBlock({}, RECOVERY, { file: "-" });
  assert.equal(unknown.pipeAgain, true);
  const out = capture();
  writeCreditBlocks("human", [unknown], false, out);
  assert.match(out.text(), /Pipe the same suite file to it again/);
});

test("a suite launched by name replays on the suite, project and targets it resolved", () => {
  const blocks = refusedTargetCreditBlocks(
    receipt(
      [
        {
          status: "started",
          runId: "run_1",
          runStatus: "running",
          host: { id: "h1", name: "Claude" },
        },
        {
          status: "failed",
          host: { id: "h2", name: "GPT" },
          error: { code: "FORBIDDEN", message: "Out", recovery: RECOVERY },
        },
      ],
      { idempotencyKey: "k1" },
    ),
    { suite: "Smoke", client: ["Claude", "GPT"] },
  );
  assert.equal(
    blocks[0]!.resumeCommand,
    "mcpjam cloud eval run --suite s1 --project p1 --client h1 --client h2 --idempotency-key k1 --resume",
  );
});

test("an approved --file - fan-out replays from the file, piped again", () => {
  const blocks = refusedTargetCreditBlocks(
    receipt(
      [
        {
          status: "started",
          runId: "run_1",
          runStatus: "running",
          host: { id: "h1", name: "Claude" },
        },
        {
          status: "failed",
          host: { id: "h2", name: "GPT" },
          error: { code: "FORBIDDEN", message: "Out", recovery: RECOVERY },
        },
      ],
      { idempotencyKey: "k1" },
    ),
    {
      file: "-",
      allowApproximated: ["refund"],
      approvalReason: "Known gap",
    },
  );
  assert.equal(
    blocks[0]!.resumeCommand,
    "mcpjam cloud eval run --file - --project p1 --allow-approximated refund --approval-reason 'Known gap' --idempotency-key k1 --resume",
  );
  assert.equal(blocks[0]!.pipeAgain, true);
});

test("an approved --all-targets launch replays the targets it resolved", () => {
  // Replayed as typed, it would also launch a target attached since.
  const block = refusedLaunchCreditBlock(
    {
      idempotencyKey: "k1",
      suiteId: "s1",
      resume: { arguments: { environments: ["env_1"], cases: ["row_1"] } },
    },
    RECOVERY,
    { file: "suite.yaml", allTargets: true, allowApproximated: ["refund"] },
  );
  assert.equal(
    block.resumeCommand,
    "mcpjam cloud eval run --file suite.yaml --environment env_1 --allow-approximated refund --idempotency-key k1 --resume",
  );
});

test("a refused solo launch replays on the project and suite in its details", () => {
  const block = refusedLaunchCreditBlock(
    {
      idempotencyKey: "k1",
      resume: {
        tool: "run_eval_suite",
        arguments: { project: "proj_1", suite: "suite_1" },
      },
    },
    RECOVERY,
    { suite: "Smoke", project: "Acme" },
  );
  assert.equal(
    block.resumeCommand,
    "mcpjam cloud eval run --suite suite_1 --project proj_1 --idempotency-key k1 --resume",
  );
});

test("a refused solo launch replays the server and case ids the SDK pinned", () => {
  // Names typed at launch could resolve to a renamed case or another server
  // by the time the user tops up; the replay keeps what the launch resolved.
  const block = refusedLaunchCreditBlock(
    {
      resume: {
        tool: "run_eval_suite",
        arguments: {
          project: "proj_1",
          suite: "suite_1",
          idempotencyKey: "minted-1",
          servers: ["srv_1"],
          cases: ["case_1"],
        },
      },
    },
    RECOVERY,
    { suite: "Smoke", server: ["github"], case: ["Login works"] },
  );
  assert.equal(
    block.resumeCommand,
    "mcpjam cloud eval run --suite suite_1 --project proj_1 --server srv_1 --case case_1 --idempotency-key minted-1 --resume",
  );
});

test("a refused solo launch replays the key and targets the SDK pinned", () => {
  // A plain `--suite` launch has no key of its own: the SDK mints one and
  // pins what `--all-targets` resolved to, so the replay is the same launch.
  const block = refusedLaunchCreditBlock(
    {
      resume: {
        tool: "run_eval_suite",
        arguments: {
          project: "proj_1",
          suite: "suite_1",
          idempotencyKey: "minted-1",
          environments: ["env_1"],
        },
      },
    },
    RECOVERY,
    { suite: "Smoke", allTargets: true, notes: "Sam's run, cost $5" },
  );
  assert.equal(
    block.resumeCommand,
    "mcpjam cloud eval run --suite suite_1 --project proj_1 --environment env_1 --notes 'Sam'\\''s run, cost $5' --idempotency-key minted-1 --resume",
  );
  // No quoting reads that note alike in bash and PowerShell; the argv does.
  assert.deepEqual(block.resumeArgv, [
    "mcpjam",
    "cloud",
    "eval",
    "run",
    "--suite",
    "suite_1",
    "--project",
    "proj_1",
    "--environment",
    "env_1",
    "--notes",
    "Sam's run, cost $5",
    "--idempotency-key",
    "minted-1",
    "--resume",
  ]);
});

test("a refused launch that ran with nothing attached replays requiring none", () => {
  // `--all-targets` on a bare suite resolved to no target. Replayed as typed,
  // it would launch every environment attached since under the replay key.
  const block = refusedLaunchCreditBlock(
    {
      resume: {
        tool: "run_eval_suite",
        arguments: {
          project: "proj_1",
          suite: "suite_1",
          idempotencyKey: "minted-1",
          requireNoAttachments: true,
        },
      },
    },
    RECOVERY,
    { suite: "Smoke", allTargets: true },
  );
  assert.equal(
    block.resumeCommand,
    "mcpjam cloud eval run --suite suite_1 --project proj_1 --require-no-attachments --idempotency-key minted-1 --resume",
  );
});

test("a stopped approved --file - run resumes from the file with its approvals", () => {
  const block = stoppedRunCreditBlock(
    { run: stoppedRun("run_1", "env_1"), recovery: RECOVERY },
    {
      file: "-",
      project: "p1",
      allowApproximated: ["refund"],
      approvalReason: "Known gap",
    },
  );
  assert.equal(
    block.resumeCommand,
    "mcpjam cloud eval run --file - --project p1 --allow-approximated refund --approval-reason 'Known gap' --idempotency-key resume:run_1 --resume --resume-from run_1",
  );
  assert.equal(block.pipeAgain, true);
});

test("a refused solo launch of a named or default target replays its pinned id", () => {
  const details = {
    resume: {
      tool: "run_eval_suite",
      arguments: {
        project: "proj_1",
        suite: "suite_1",
        idempotencyKey: "k1",
        environments: ["env_stg"],
      },
    },
  };
  const expected =
    "mcpjam cloud eval run --suite suite_1 --project proj_1 --environment env_stg --idempotency-key k1 --resume";
  assert.equal(
    refusedLaunchCreditBlock(details, RECOVERY, {
      suite: "Smoke",
      environment: ["Staging"],
    }).resumeCommand,
    expected,
  );
  assert.equal(
    refusedLaunchCreditBlock(details, RECOVERY, { suite: "Smoke" })
      .resumeCommand,
    expected,
  );
});

test("a refused target with a wait, or another failure, is not a block", () => {
  const blocks = refusedTargetCreditBlocks(
    receipt([
      {
        status: "failed",
        host: { id: "h1", name: "Claude" },
        error: {
          code: "FORBIDDEN",
          message: "Out",
          recovery: { ...RECOVERY, action: "wait" },
        },
      },
      {
        status: "failed",
        host: { id: "h2", name: "GPT" },
        error: { code: "VALIDATION_ERROR", message: "no servers" },
      },
    ]),
    { suite: "s1", allTargets: true },
  );
  assert.deepEqual(blocks, []);
});

test("one step printed once, then a labelled resume per blocked target", () => {
  const refused: CreditBlock = {
    target: "Staging (env_stg)",
    recovery: RECOVERY,
    resumeCommand:
      "mcpjam cloud eval run --suite s1 --environment env_stg --resume",
    resumeArgv: [],
  };
  const stopped = stoppedRunCreditBlock(
    {
      run: stoppedRun("run_2", "env_prod"),
      recovery: RECOVERY,
      incompleteCases: {
        cases: [
          { testCaseId: "c1", title: "Refund flow" },
          { testCaseId: "c2", title: "Login" },
        ],
        truncated: false,
      },
    },
    { suite: "Smoke", allTargets: true },
  );
  const out = capture();
  writeCreditBlocks("human", [refused, stopped], false, out);
  assert.equal(
    out.text(),
    [
      "Recovery: Upgrade to Pro to keep going: https://app.mcpjam.com/billing",
      "Resume Staging (env_stg): mcpjam cloud eval run --suite s1 --environment env_stg --resume",
      "Resume Prod (run run_2): mcpjam cloud eval run --suite s1 --idempotency-key resume:run_2 --resume --resume-from run_2",
      'Incomplete (the resume reruns these): "Refund flow", "Login"',
      "",
    ].join("\n"),
  );
});

test("under --resume it says still blocked and prints no command", () => {
  const out = capture();
  writeCreditBlocks(
    "human",
    [{ target: "", recovery: RECOVERY, resumeCommand: "x", resumeArgv: [] }],
    true,
    out,
  );
  assert.equal(
    out.text(),
    "Still blocked: Upgrade to Pro to keep going: https://app.mcpjam.com/billing\n",
  );
});

test("under --resume a run that started and then stopped keeps its command", () => {
  const stopped = stoppedRunCreditBlock(
    { run: stoppedRun("run_2", "env_1"), recovery: RECOVERY },
    { suite: "Smoke", project: "p1" },
  );
  const out = capture();
  writeCreditBlocks("human", [stopped], true, out);
  assert.equal(
    out.text(),
    "Recovery: Upgrade to Pro to keep going: https://app.mcpjam.com/billing\n" +
      `Resume: ${stopped.resumeCommand}\n`,
  );
  assert.deepEqual(creditBlocksJsonFields([stopped], true, true), {
    resumeCommand: stopped.resumeCommand,
    resumeArgv: stopped.resumeArgv,
  });
});

test("JSON: a solo block stays top-level, a fan-out lists every target", () => {
  const block: CreditBlock = {
    target: "Prod (env_prod)",
    recovery: RECOVERY,
    resumeCommand: "cmd",
    resumeArgv: ["cmd"],
  };
  assert.deepEqual(creditBlocksJsonFields([block], false, true), {
    resumeCommand: "cmd",
    resumeArgv: ["cmd"],
  });
  assert.deepEqual(creditBlocksJsonFields([block], true, false), {
    creditBlocks: [
      {
        target: "Prod (env_prod)",
        creditRecovery: RECOVERY,
        stillBlocked: true,
      },
    ],
  });
  assert.deepEqual(creditBlocksJsonFields([], false, false), {});
});

test("a launch that did not wait: a block outranks a setup failure beside it", () => {
  const block: CreditBlock = {
    target: "t",
    recovery: RECOVERY,
    resumeCommand: "c",
    resumeArgv: [],
  };
  assert.equal(launchCreditExitCode({ failedCount: 1 }, [block]), 6);
  // The other target failed to launch: a setup failure (4), not a verdict.
  assert.equal(launchCreditExitCode({ failedCount: 2 }, [block]), 6);
  assert.equal(launchCreditExitCode({ failedCount: 1 }, []), 1);
  assert.equal(launchCreditExitCode({ failedCount: 0 }, []), 0);
});

test("reads each run's stop from its record and lists its unfinished cases", async () => {
  const blocked = { ...stoppedRun("run_1", "env_a"), creditRecovery: RECOVERY };
  const clean: PlatformEvalRun = {
    ...stoppedRun("run_2", "env_b"),
    status: "completed",
  };
  const reads: string[] = [];
  const stops = await readRunCreditStops(
    {
      listEvalRunIterations: async ({ runId }) => {
        reads.push(runId);
        return { items: [] };
      },
    },
    undefined,
    "p1",
    [blocked, clean],
    new Map([
      [
        "run_1",
        {
          iterations: [
            { testCaseId: "c0", title: "Search", status: "completed" },
            { testCaseId: "c1", title: "Refund flow", status: "skipped" },
          ],
        },
      ],
    ]),
  );
  assert.equal(stops.length, 1);
  assert.equal(stops[0]!.run.id, "run_1");
  // Without the backend's selection the trials cannot list a case that never
  // got one, so the preview says there may be more.
  assert.deepEqual(stops[0]!.incompleteCases, {
    cases: [{ testCaseId: "c1", title: "Refund flow" }],
    truncated: true,
  });
  assert.deepEqual(reads, []);
});
