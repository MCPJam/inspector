/**
 * `eval validate` and `eval export` — the two disk-facing halves of the suite
 * file.
 *
 * What is worth asserting here, over and above "the command ran":
 *
 *  - `eval validate` reaches NO network and needs NO key. It is driven below
 *    with no `--api-key`, no `--api-url` and no fixture server at all, so a
 *    client construction sneaking into it would fail the test rather than
 *    quietly work on the author's machine.
 *  - The three exit codes mean three different things, and the difference
 *    between 1 and 2 is the whole point: 1 is a verdict on the file, 2 means
 *    no verdict was reached.
 *  - `eval export` writes NOTHING when it cannot represent a suite. The
 *    assertion is on the DIRECTORY being empty, not on the command failing —
 *    a partial file plus a non-zero exit would pass the weaker check.
 *  - A repeated export of the same legacy case produces the same case id. A
 *    minted id would pass every other test in this file and fork the case's
 *    history on the second run.
 */

import assert from "node:assert/strict";
import {
  cleanTelemetryEnv,
  createRecordingClient,
  createStatePath,
} from "./support/telemetry-harness.js";
import { createServer, type Server } from "node:http";
import test, { describe } from "node:test";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadEvalSuiteFile } from "@mcpjam/sdk";
import {
  fractionToPercent,
  modalIterations,
  percentToFraction,
} from "../src/lib/eval-suite-export.js";
import {
  resolveFileRunIdempotencyKey,
  fileCaseToCreateBody,
  fileCaseToUpdateBody,
  looksLikeCreateEvalApiJson,
  looksLikeVersionedSuiteFile,
  sha256HexOfBuffer,
} from "../src/lib/eval-run-file.js";
import { main } from "../src/index.js";
import { runCli } from "./support/task-cli-harness.js";

const telemetryDisabled = {
  env: { ...process.env, MCPJAM_TELEMETRY_DISABLED: "1" },
};

/**
 * The two helpers below mutate PROCESS-GLOBAL state — `captureProcessOutput`
 * replaces `process.stdout.write`/`process.stderr.write`, and `withTempDir`
 * calls `process.chdir` (which `eval export`'s default path resolution needs).
 * Both restore in `finally`, which is correct only while the tests in this file
 * run one at a time. `node:test` runs subtests within a file sequentially by
 * default; do NOT enable concurrency here, or one test will capture another's
 * output and read another's working directory.
 */

async function captureProcessOutput<T>(fn: () => Promise<T>): Promise<{
  result: T;
  stdout: string;
  stderr: string;
}> {
  const originalStdoutWrite = process.stdout.write.bind(process.stdout);
  const originalStderrWrite = process.stderr.write.bind(process.stderr);
  let stdout = "";
  let stderr = "";

  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    if (typeof chunk === "string") {
      stdout += chunk;
      return true;
    }
    return (originalStdoutWrite as (...args: unknown[]) => boolean)(
      chunk,
      ...rest
    );
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    if (typeof chunk === "string") {
      stderr += chunk;
      return true;
    }
    return (originalStderrWrite as (...args: unknown[]) => boolean)(
      chunk,
      ...rest
    );
  }) as typeof process.stderr.write;

  try {
    const result = await fn();
    return { result, stdout, stderr };
  } finally {
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
  }
}

/**
 * Run with NO Cloud credentials resolvable, whatever the machine has.
 *
 * `withTempDir` changes the working directory and nothing else, so a
 * contributor already logged into MCPJam Cloud kept a readable
 * `$XDG_CONFIG_HOME/mcpjam/auth.json` — and a test asserting "this fails for
 * want of a credential" instead authenticated, reached the PRODUCTION API and
 * failed on a project lookup. That is two defects: a suite that only fails for
 * logged-in contributors, and a unit test making a live request nobody asked
 * for.
 *
 * `MCPJAM_AUTH_FILE` is the store's own documented override ("Explicit
 * override for CI and tests" in `auth-store.ts`) and is honoured on every
 * platform, unlike `XDG_CONFIG_HOME`. Pointed at a path inside the temp dir
 * that is never created, it reads as "no stored auth". The credential-bearing
 * environment variables are cleared alongside it, since any one of them would
 * satisfy the credential the test needs absent.
 */
async function withoutStoredCredentials<T>(
  dir: string,
  run: () => Promise<T>
): Promise<T> {
  const overridden = [
    "MCPJAM_AUTH_FILE",
    "MCPJAM_API_KEY",
    "MCPJAM_API_URL",
    "MCPJAM_PROJECT",
    "MCPJAM_PROJECT_ID",
  ] as const;
  const previous = new Map(overridden.map((key) => [key, process.env[key]]));
  try {
    for (const key of overridden) delete process.env[key];
    process.env.MCPJAM_AUTH_FILE = path.join(dir, "absent-auth.json");
    return await run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function withTempDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  // `realpath`, because the commands under test resolve their output paths
  // against `process.cwd()`. On macOS `os.tmpdir()` is `/var/folders/...`, a
  // symlink to `/private/var/folders/...`, and `process.cwd()` reports the
  // resolved form — so a path built from the UNRESOLVED `dir` and one the
  // command resolved compare unequal here and equal on Linux. That is a test
  // that only holds in CI, which is the one place a test cannot be debugged.
  const dir = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "mcpjam-suite-file-"))
  );
  const previous = process.cwd();
  try {
    process.chdir(dir);
    return await run(dir);
  } finally {
    process.chdir(previous);
    await rm(dir, { recursive: true, force: true });
  }
}

// ── the file under test ──────────────────────────────────────────────────────

const VALID_SUITE_FILE = `schemaVersion: "1"
mode: agentWorkflow
reportingMode: standard
suite:
  id: s_billing
  name: Billing smoke
target:
  servers:
    - name: billing
defaults:
  model: anthropic/claude-sonnet-4-6
  repetitions: 5
  passThreshold: 0.8
  validity: {}
cases:
  - id: c_refund
    title: Refunds a duplicate charge
    steps:
      - id: step-1
        kind: prompt
        prompt: Refund the duplicate charge on invoice 4471.
`;

/** The same suite with a code evaluator, a setup script and grading settings. */
const CODE_GRADING_SUITE_FILE = VALID_SUITE_FILE.replace(
  "  validity: {}\n",
  `  validity: {}
  codeEvaluators:
    - id: totals
      fileName: check_totals.py
      script: print(1)
      role: required
  scripts:
    iterationSetup: echo seed
  grading:
    files:
      - /home/user/report.json
`
);

/**
 * The same suite, converted from an upstream runner rather than authored here.
 *
 * One case per mapping status, and a disabled one — the combination the sync
 * path has to keep straight: every declared case is PERSISTED with its claim,
 * and only the enabled ones are executed.
 */
const IMPORTED_SUITE_FILE = `schemaVersion: "1"
mode: agentWorkflow
reportingMode: standard
suite:
  id: s_billing
  name: Billing smoke
target:
  servers:
    - name: billing
defaults:
  model: anthropic/claude-sonnet-4-6
  repetitions: 5
  passThreshold: 0.8
  validity: {}
cases:
  - id: c_refund
    title: Refunds a duplicate charge
    steps:
      - id: step-1
        kind: prompt
        prompt: Refund the duplicate charge on invoice 4471.
    import:
      status: exact
      sourceCaseKey: upstream/refunds/duplicate-charge
      note: "1:1 with the upstream single-turn assertion form."
  - id: c_window
    title: Refuses to refund outside the window
    steps:
      - id: step-1
        kind: prompt
        prompt: Refund the charge from 2019.
    import:
      status: approximated
      sourceCaseKey: upstream/refunds/out-of-window
      note: Upstream asserted on a rendered string; mapped to the negative-case rule.
  - id: c_browser
    title: Replays a recorded browser session
    disabled: true
    steps:
      - id: step-1
        kind: prompt
        prompt: Walk through the checkout flow.
    import:
      status: unsupported
      note: Upstream drove a real browser; no counterpart here.
provenance:
  sourceHash: e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
  sourceFormat: upstream-evals
  reportHash: 2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae
`;

// ── the hosted suite fixture ─────────────────────────────────────────────────

type SuiteOverrides = Record<string, unknown>;
type CaseOverrides = Record<string, unknown>;

function suiteDetail(overrides: SuiteOverrides = {}): Record<string, unknown> {
  return {
    id: "s_billing",
    name: "Billing smoke",
    description: null,
    projectId: "proj-alpha",
    environment: { servers: ["billing"], computerEnvironment: null },
    executionConfig: { model: "anthropic/claude-sonnet-4-6" },
    hosts: [],
    settings: {
      minimumAccuracy: 80,
      matchOptions: null,
      checks: [],
      judge: { enabled: false, model: null },
    },
    schedule: { enabled: false, intervalMinutes: null },
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

function evalCase(overrides: CaseOverrides = {}): Record<string, unknown> {
  return {
    id: "case_row_1",
    title: "Refunds a duplicate charge",
    steps: [
      {
        id: "step-1",
        kind: "prompt",
        prompt: "Refund the duplicate charge on invoice 4471.",
      },
    ],
    iterations: 5,
    isNegative: false,
    models: [],
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

async function startSuiteFixture(state: {
  detail: Record<string, unknown>;
  cases: Record<string, unknown>[];
  nextCursor?: string;
}): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server: Server = createServer(async (req, res) => {
    for await (const _chunk of req) {
      // Drain: nothing here takes a body, and an unread request stream keeps
      // the socket open past the response.
    }
    const url = new URL(req.url ?? "/", "http://fixture");
    res.setHeader("content-type", "application/json");

    if (url.pathname === "/api/v1/projects") {
      res.end(
        JSON.stringify({
          items: [
            {
              id: "proj-alpha",
              name: "Alpha",
              description: null,
              icon: null,
              organizationId: "org-1",
              visibility: null,
              createdAt: 1,
              updatedAt: 200,
            },
          ],
        })
      );
      return;
    }
    if (url.pathname === "/api/v1/projects/proj-alpha/environments") {
      const environmentIds =
        (state.detail.environmentIds as string[] | undefined) ?? [];
      res.end(
        JSON.stringify({
          items: environmentIds.map((id, index) => ({
            id,
            name: index === 0 ? "Production" : `Environment ${index + 1}`,
            projectId: "proj-alpha",
            hostId: "h1",
            standaloneServerIds: [],
            selectedServerIds: [],
            pluginPins: [],
            modelId: null,
            revision: 1,
            archived: false,
            createdAt: 1,
            updatedAt: 2,
          })),
        })
      );
      return;
    }
    const environmentResolve =
      /^\/api\/v1\/projects\/proj-alpha\/environments\/([^/]+)\/resolve$/.exec(
        url.pathname
      );
    if (environmentResolve) {
      res.end(
        JSON.stringify({
          environment: {
            id: environmentResolve[1],
            name: "Production",
            revision: 1,
          },
          host: { id: "h1", name: "Claude Desktop" },
          servers: [],
          selectedServerIds: [],
          effectiveServerIds: [],
          plugins: [],
          model: null,
        })
      );
      return;
    }
    if (url.pathname === "/api/v1/projects/proj-alpha/eval-suites") {
      res.end(
        JSON.stringify({
          items: [
            {
              id: state.detail.id,
              name: state.detail.name,
              projectId: "proj-alpha",
              createdAt: 1,
              updatedAt: 2,
              latestRun: null,
              totals: { passed: 0, failed: 0, runs: 0 },
              passRateTrend: [],
            },
          ],
        })
      );
      return;
    }
    if (
      url.pathname ===
      `/api/v1/projects/proj-alpha/eval-suites/${state.detail.id}`
    ) {
      res.end(JSON.stringify(state.detail));
      return;
    }
    if (
      url.pathname ===
      `/api/v1/projects/proj-alpha/eval-suites/${state.detail.id}/cases`
    ) {
      res.end(
        JSON.stringify({
          items: state.cases,
          ...(state.nextCursor ? { nextCursor: state.nextCursor } : {}),
        })
      );
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: { message: `no route ${url.pathname}` } }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (typeof address === "string" || address === null) {
    throw new Error("fixture server did not bind a port");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}/api/v1`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      ),
  };
}

function exportArgv(baseUrl: string, ...args: string[]): string[] {
  return [
    "node",
    "mcpjam",
    "cloud",
    "eval",
    "export",
    ...args,
    "--api-key",
    "sk_test",
    "--api-url",
    baseUrl,
    "--format",
    "json",
  ];
}

/** Run `eval export` against a one-shot fixture built from these overrides. */
async function runExport(
  state: {
    detail?: SuiteOverrides;
    cases?: CaseOverrides[];
    nextCursor?: string;
  },
  ...args: string[]
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const fixture = await startSuiteFixture({
    detail: suiteDetail(state.detail ?? {}),
    cases: (state.cases ?? [{}]).map((overrides) => evalCase(overrides)),
    ...(state.nextCursor ? { nextCursor: state.nextCursor } : {}),
  });
  try {
    const run = await captureProcessOutput(() =>
      main(exportArgv(fixture.baseUrl, ...args), {
        telemetry: telemetryDisabled,
      })
    );
    return {
      exitCode: run.result.exitCode,
      stdout: run.stdout,
      stderr: run.stderr,
    };
  } finally {
    await fixture.close();
  }
}

// ── the percent → fraction conversion ────────────────────────────────────────

describe("percentToFraction", () => {
  test("shifts the decimal point exactly, in decimal", () => {
    // `85 / 100` in binary floating point is the nearest double, and
    // `(85 / 100) * 100` is 85.00000000000001 — so a divide-then-verify
    // conversion would reject almost every percent a person has typed. These
    // are the values the hosted `minimumAccuracy` actually carries.
    const cases: Array<[number, number]> = [
      [0, 0],
      [1, 0.01],
      [7, 0.07],
      [20, 0.2],
      [80, 0.8],
      [85, 0.85],
      [99, 0.99],
      [100, 1],
      [0.5, 0.005],
      [5.5, 0.055],
      [12.345, 0.12345],
      [33.333333, 0.33333333],
      // Below 1e-6 `Number.prototype.toString` switches to exponential
      // notation. These are ordinary decimals and must convert on their
      // digits, not be refused for how JavaScript happens to print them.
      [0.0001, 0.000001],
      [0.00001, 1e-7],
      [1e-7, 1e-9],
    ];
    for (const [percent, fraction] of cases) {
      assert.equal(percentToFraction(percent), fraction, `${percent}%`);
    }
  });

  test("refuses anything it cannot represent without losing a digit", () => {
    for (const percent of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      // Percents carrying more significant digits than the shifted decimal
      // survives as a double. The file would otherwise claim a threshold
      // fractionally different from the one the dashboard grades with.
      0.1 + 0.2, // 0.30000000000000004
      12.345678901234567,
      3.0000000000000004,
    ]) {
      assert.equal(percentToFraction(percent), null, String(percent));
    }
  });
});

describe("fractionToPercent", () => {
  test("is the inverse of percentToFraction on the hosted values", () => {
    const percents = [
      0, 1, 7, 20, 80, 85, 99, 100, 0.5, 5.5, 12.345, 33.333333, 0.0001,
      0.00001, 1e-7,
    ];
    for (const percent of percents) {
      const fraction = percentToFraction(percent);
      assert.notEqual(fraction, null, `${percent}%`);
      assert.equal(fractionToPercent(fraction!), percent, `${percent}%`);
    }
  });

  test("refuses anything it cannot represent without losing a digit", () => {
    for (const fraction of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      // More significant digits than a double keeps after the two-place
      // left-shift. `0.1 + 0.2` is the refuse case the OTHER direction
      // (`percentToFraction`); shifting it left lands on a representable
      // percent, so it is not a loss here.
      Number("0.123456789012345678"),
    ]) {
      assert.equal(fractionToPercent(fraction), null, String(fraction));
    }
  });
});

describe("directed --file overload", () => {
  test("sniffs a versioned suite file in YAML and JSON", () => {
    assert.equal(looksLikeVersionedSuiteFile(VALID_SUITE_FILE), true);
    assert.equal(
      looksLikeVersionedSuiteFile(
        JSON.stringify({
          schemaVersion: "1",
          mode: "agentWorkflow",
          suite: { id: "s_billing", name: "Billing" },
        })
      ),
      true
    );
    assert.equal(
      looksLikeVersionedSuiteFile('{"name":"smoke","cases":[]}'),
      false
    );
  });

  test("detects create-API JSON and ignores suite files", () => {
    assert.equal(
      looksLikeCreateEvalApiJson(
        JSON.stringify({
          name: "Authored smoke",
          cases: [{ title: "echo", steps: [] }],
        })
      ),
      true
    );
    assert.equal(
      looksLikeCreateEvalApiJson(
        JSON.stringify({
          name: "Authored smoke",
          tests: [{ title: "echo", steps: [] }],
        })
      ),
      true
    );
    assert.equal(looksLikeCreateEvalApiJson(VALID_SUITE_FILE), false);
  });
});

describe("modalIterations", () => {
  test("picks the most common count, smallest on a tie", () => {
    assert.equal(modalIterations([5, 5, 9]), 5);
    assert.equal(modalIterations([9, 5, 5]), 5);
    // A tie must resolve the SAME way whatever order the cases arrive in, or
    // an export's diff moves when somebody reorders the suite.
    assert.equal(modalIterations([9, 3]), 3);
    assert.equal(modalIterations([3, 9]), 3);
    assert.equal(modalIterations([]), 1);
  });
});

// ── eval validate ────────────────────────────────────────────────────────────

describe("eval validate", () => {
  test("exits 0 on a valid file, with no key and no server", async () => {
    await withTempDir(async (dir) => {
      const file = path.join(dir, "suite.yaml");
      await writeFile(file, VALID_SUITE_FILE, "utf8");

      // No `--api-key`, no `--api-url`, and no fixture server is listening.
      // Anything that tried to authenticate or fetch would fail here.
      const run = await captureProcessOutput(() =>
        main(
          [
            "node",
            "mcpjam",
            "cloud",
            "eval",
            "validate",
            "--file",
            file,
            "--format",
            "json",
          ],
          { telemetry: telemetryDisabled }
        )
      );

      assert.equal(run.result.exitCode, 0);
      const payload = JSON.parse(run.stdout);
      assert.equal(payload.valid, true);
      assert.equal(payload.suite.id, "s_billing");
      assert.equal(payload.suite.cases, 1);
      assert.deepEqual(payload.findings, []);
    });
  });

  test("--project is an OPT-IN that authenticates; it is never implied", async () => {
    await withTempDir(async (dir) => {
      const file = path.join(dir, "suite.yaml");
      await writeFile(file, VALID_SUITE_FILE, "utf8");
      const run = await withoutStoredCredentials(dir, () =>
        captureProcessOutput(() =>
          main(
            [
              "node",
              "mcpjam",
              "cloud",
              "eval",
              "validate",
              "--file",
              file,
              "--project",
              "Alpha",
              "--format",
              "json",
            ],
            { telemetry: telemetryDisabled }
          )
        )
      );
      // With no credential the command fails as a CREDENTIAL problem, not as a
      // verdict on the file: asking about a live project is a different
      // question from asking whether the bytes are contract-valid, and a
      // caller who cannot ask the first must not be told the answer to it.
      assert.notEqual(run.result.exitCode, 0);
      assert.match(run.stdout + run.stderr, /Not logged in|api key/i);
    });
  });

  test("exits 1 when the file parsed but lost on the contract", async () => {
    await withTempDir(async (dir) => {
      const file = path.join(dir, "suite.yaml");
      await writeFile(
        file,
        VALID_SUITE_FILE.replace("id: c_refund", 'id: "not a valid id"'),
        "utf8"
      );
      const run = await captureProcessOutput(() =>
        main(
          [
            "node",
            "mcpjam",
            "cloud",
            "eval",
            "validate",
            "--file",
            file,
            "--format",
            "json",
          ],
          { telemetry: telemetryDisabled }
        )
      );

      assert.equal(run.result.exitCode, 1);
      const payload = JSON.parse(run.stdout);
      assert.equal(payload.valid, false);
      assert.equal(payload.stage, "contract");
      assert.equal(payload.findings[0].pointer, "cases[0].id");
      assert.equal(payload.findings[0].code, "SUITE_FILE_INVALID");
    });
  });

  test("reports every finding, not just the first", async () => {
    await withTempDir(async (dir) => {
      const file = path.join(dir, "suite.yaml");
      await writeFile(
        file,
        VALID_SUITE_FILE.replace(
          "  passThreshold: 0.8",
          "  passThreshold: 85"
        ).replace("mode: agentWorkflow", "mode: serverContract"),
        "utf8"
      );
      const run = await captureProcessOutput(() =>
        main(
          [
            "node",
            "mcpjam",
            "cloud",
            "eval",
            "validate",
            "--file",
            file,
            "--format",
            "json",
          ],
          { telemetry: telemetryDisabled }
        )
      );

      assert.equal(run.result.exitCode, 1);
      const payload = JSON.parse(run.stdout);
      assert.ok(payload.findings.length >= 2, run.stdout);
      const pointers = payload.findings.map(
        (entry: { pointer: string }) => entry.pointer
      );
      assert.ok(pointers.includes("mode"), run.stdout);
      assert.ok(pointers.includes("defaults.passThreshold"), run.stdout);
      // A reserved value is reported AS RESERVED, not as a generic enum miss.
      const mode = payload.findings.find(
        (entry: { pointer: string }) => entry.pointer === "mode"
      );
      assert.match(mode.message, /reserved/);
    });
  });

  test("exits 2 on malformed YAML, and names a location", async () => {
    await withTempDir(async (dir) => {
      const file = path.join(dir, "suite.yaml");
      await writeFile(file, "suite:\n  id: [1, 2\n  name: broken\n", "utf8");
      const run = await captureProcessOutput(() =>
        main(
          [
            "node",
            "mcpjam",
            "cloud",
            "eval",
            "validate",
            "--file",
            file,
            "--format",
            "json",
          ],
          { telemetry: telemetryDisabled }
        )
      );

      assert.equal(run.result.exitCode, 2);
      const payload = JSON.parse(run.stdout);
      assert.equal(payload.stage, "parse");
      assert.equal(payload.findings[0].code, "SUITE_FILE_YAML_INVALID");
      assert.ok(payload.findings[0].location.line > 0);
    });
  });

  test("exits 2 on an unreadable file", async () => {
    await withTempDir(async (dir) => {
      const run = await captureProcessOutput(() =>
        main(
          [
            "node",
            "mcpjam",
            "cloud",
            "eval",
            "validate",
            "--file",
            path.join(dir, "does-not-exist.yaml"),
            "--format",
            "json",
          ],
          { telemetry: telemetryDisabled }
        )
      );
      assert.equal(run.result.exitCode, 2);
      assert.match(JSON.parse(run.stderr).error.code, /USAGE_ERROR/);
    });
  });

  test("exits 2 on an oversize file, and truncates nothing", async () => {
    await withTempDir(async (dir) => {
      const file = path.join(dir, "suite.yaml");
      const padding = "#".repeat(
        1_048_577 - Buffer.byteLength(VALID_SUITE_FILE)
      );
      await writeFile(file, `${VALID_SUITE_FILE}${padding}`, "utf8");
      const run = await captureProcessOutput(() =>
        main(
          [
            "node",
            "mcpjam",
            "cloud",
            "eval",
            "validate",
            "--file",
            file,
            "--format",
            "json",
          ],
          { telemetry: telemetryDisabled }
        )
      );

      assert.equal(run.result.exitCode, 2);
      const payload = JSON.parse(run.stdout);
      assert.equal(payload.stage, "input");
      assert.equal(payload.findings[0].code, "SUITE_FILE_TOO_LARGE");
      // The file on disk is untouched: rejecting is not trimming.
      assert.equal(Buffer.byteLength(await readFile(file, "utf8")), 1_048_577);
    });
  });

  test("--file - reads the suite from stdin and labels it <stdin>", async () => {
    // The one test in this file that spawns the CLI instead of calling `main()`
    // in-process. `readSuiteFileInput` reads file descriptor 0 directly, and a
    // process cannot repoint its own fd 0 from JavaScript — so the only honest
    // way to exercise the branch the docs advertise is to be a parent with a
    // pipe.
    const run = await runCli(
      ["cloud", "eval", "validate", "--file", "-", "--format", "json"],
      VALID_SUITE_FILE
    );

    assert.equal(run.exitCode, 0, run.stdout);
    const payload = JSON.parse(run.stdout);
    assert.equal(payload.valid, true);
    assert.equal(payload.file, "<stdin>");
    assert.equal(payload.suite.id, "s_billing");
  });

  test("--format human says what is wrong in prose", async () => {
    await withTempDir(async (dir) => {
      const file = path.join(dir, "suite.yaml");
      await writeFile(
        file,
        VALID_SUITE_FILE.replace("id: c_refund", 'id: "not a valid id"'),
        "utf8"
      );
      const run = await captureProcessOutput(() =>
        main(
          [
            "node",
            "mcpjam",
            "cloud",
            "eval",
            "validate",
            "--file",
            file,
            "--format",
            "human",
          ],
          { telemetry: telemetryDisabled }
        )
      );
      assert.equal(run.result.exitCode, 1);
      assert.match(run.stdout, /invalid \(1 finding\)/);
      assert.match(run.stdout, /SUITE_FILE_INVALID cases\[0\]\.id:/);
    });
  });

  test("--format json output is byte-identical across two runs", async () => {
    await withTempDir(async (dir) => {
      const file = path.join(dir, "suite.yaml");
      await writeFile(
        file,
        VALID_SUITE_FILE.replace("id: c_refund", 'id: "not a valid id"'),
        "utf8"
      );
      const argv = [
        "node",
        "mcpjam",
        "cloud",
        "eval",
        "validate",
        "--file",
        file,
        "--format",
        "json",
      ];
      const first = await captureProcessOutput(() =>
        main(argv, { telemetry: telemetryDisabled })
      );
      const second = await captureProcessOutput(() =>
        main(argv, { telemetry: telemetryDisabled })
      );
      assert.equal(first.stdout, second.stdout);
      assert.equal(first.result.exitCode, second.result.exitCode);
    });
  });
});

// ── eval export ──────────────────────────────────────────────────────────────

describe("eval export", () => {
  test("writes declaredId as suite.id for a file-owned suite", async () => {
    await withTempDir(async () => {
      const run = await runExport(
        { detail: { declaredId: "s_billing_file" } },
        "--suite",
        "Billing smoke"
      );
      assert.equal(run.exitCode, 0, run.stderr);
      const loaded = loadEvalSuiteFile(
        await readFile(JSON.parse(run.stdout).path, "utf8")
      );
      assert.equal(loaded.ok, true);
      if (!loaded.ok) return;
      assert.equal(loaded.authored.suite.id, "s_billing_file");
    });
  });

  test("uses a derived suite identity and preserves case scenarios on export", async () => {
    await withTempDir(async () => {
      const run = await runExport(
        { cases: [{ scenario: "checkout" }] },
        "--suite",
        "Billing smoke"
      );
      assert.equal(run.exitCode, 0, run.stderr);
      const loaded = loadEvalSuiteFile(
        await readFile(JSON.parse(run.stdout).path, "utf8")
      );
      assert.equal(loaded.ok, true);
      if (!loaded.ok) return;
      assert.equal(loaded.authored.suite.id, "s_export_s_billing");
      assert.equal(loaded.authored.cases[0].scenario, "checkout");
    });
  });

  test("writes a file that reads back as the same suite", async () => {
    await withTempDir(async (dir) => {
      const run = await runExport({}, "--suite", "Billing smoke");
      assert.equal(run.exitCode, 0, run.stderr);

      const payload = JSON.parse(run.stdout);
      assert.equal(payload.exported, true);
      assert.equal(payload.cases, 1);
      assert.equal(
        path.relative(dir, payload.path),
        path.join(".mcpjam", "evals", "s_export_s_billing.yaml")
      );

      const text = await readFile(payload.path, "utf8");
      const reloaded = loadEvalSuiteFile(text);
      assert.equal(reloaded.ok, true);
      if (!reloaded.ok) return;
      // Export writes dialect 1, whose count is spelled `repetitions`.
      assert.equal(reloaded.authored.schemaVersion, "1");
      if (reloaded.authored.schemaVersion !== "1") return;
      assert.equal(reloaded.authored.suite.id, "s_export_s_billing");
      assert.equal(reloaded.authored.defaults.passThreshold, 0.8);
      assert.equal(reloaded.authored.defaults.repetitions, 5);
      assert.deepEqual(reloaded.authored.target.servers, [{ name: "billing" }]);
      assert.equal(reloaded.authored.cases[0].steps[0].id, "step-1");
      // Nothing the loader resolves was written into the file.
      assert.deepEqual(reloaded.authored.defaults.validity, {});
      assert.equal(reloaded.authored.provenance, undefined);
      assert.equal(reloaded.authored.cases[0].import, undefined);
    });
  });

  test("exports code evaluators, scripts and grading settings", async () => {
    await withTempDir(async () => {
      const evaluator = {
        id: "totals",
        fileName: "check_totals.py",
        script: "print(1)\n",
        role: "required",
      };
      const run = await runExport(
        {
          detail: {
            settings: {
              minimumAccuracy: 80,
              matchOptions: null,
              checks: [],
              judge: { enabled: false, model: null },
              codeEvaluators: [evaluator],
              scripts: { runCleanup: "echo bye" },
              grading: null,
            },
          },
        },
        "--suite",
        "Billing smoke"
      );
      assert.equal(run.exitCode, 0, run.stderr);
      const reloaded = loadEvalSuiteFile(
        await readFile(JSON.parse(run.stdout).path, "utf8")
      );
      assert.equal(reloaded.ok, true);
      if (!reloaded.ok) return;
      assert.deepEqual(reloaded.authored.defaults.codeEvaluators, [evaluator]);
      assert.deepEqual(reloaded.authored.defaults.scripts, {
        runCleanup: "echo bye",
      });
      assert.equal(reloaded.authored.defaults.grading, undefined);
    });
  });

  test("keeps a case's replies to a server's question, so a re-sync does not clear them", async () => {
    await withTempDir(async () => {
      const replies = [
        { message: "name", action: "accept", content: { name: "Ada" } },
        { action: "decline" },
      ];
      const run = await runExport(
        { cases: [{ inputAnswers: replies }] },
        "--suite",
        "Billing smoke"
      );
      assert.equal(run.exitCode, 0, run.stderr);
      const loaded = loadEvalSuiteFile(
        await readFile(JSON.parse(run.stdout).path, "utf8")
      );
      assert.equal(loaded.ok, true);
      if (!loaded.ok) return;
      assert.deepEqual(loaded.authored.cases[0].inputAnswers, replies);
    });
  });

  test("keeps a case's approval rules, so a re-sync does not clear them", async () => {
    await withTempDir(async () => {
      const rules = [{ tool: "cancel_booking", action: "deny" }];
      const run = await runExport(
        { cases: [{ toolApprovals: rules }] },
        "--suite",
        "Billing smoke"
      );
      assert.equal(run.exitCode, 0, run.stderr);
      const loaded = loadEvalSuiteFile(
        await readFile(JSON.parse(run.stdout).path, "utf8")
      );
      assert.equal(loaded.ok, true);
      if (!loaded.ok) return;
      assert.deepEqual(loaded.authored.cases[0].toolApprovals, rules);
    });
  });

  test("exports execution config, hosts, and one resolved environment", async () => {
    await withTempDir(async () => {
      const run = await runExport(
        {
          detail: {
            environment: { servers: [], computerEnvironment: null },
            environmentIds: ["env-a"],
            executionConfig: {
              model: "anthropic/claude-sonnet-4-6",
              systemPrompt: "Be terse.",
              temperature: 0.2,
            },
            hosts: [
              {
                id: "h1",
                name: "Claude Desktop",
                servers: ["billing"],
              },
            ],
            settings: {
              minimumAccuracy: 80,
              matchOptions: null,
              checks: [],
              judge: {
                enabled: true,
                autoRun: false,
                model: "anthropic/claude-sonnet-4-6",
                rubric: { instructions: "Require confirming evidence" },
              },
            },
          },
        },
        "--suite",
        "Billing smoke"
      );
      assert.equal(run.exitCode, 0, run.stderr);
      const reloaded = loadEvalSuiteFile(
        await readFile(JSON.parse(run.stdout).path, "utf8")
      );
      assert.equal(reloaded.ok, true);
      if (!reloaded.ok) return;
      assert.equal(reloaded.authored.defaults.judge?.autoRun, false);
      assert.deepEqual(reloaded.authored.defaults.judge?.rubric, {
        instructions: "Require confirming evidence",
      });
      assert.equal(reloaded.authored.target.environment, "Production");
      assert.deepEqual(reloaded.authored.target.servers, undefined);
      assert.deepEqual(reloaded.authored.target.hosts, [
        {
          id: "h1",
          name: "Claude Desktop",
          servers: [{ name: "billing" }],
        },
      ]);
      assert.equal(reloaded.authored.defaults.systemPrompt, "Be terse.");
      assert.equal(reloaded.authored.defaults.temperature, 0.2);
    });
  });

  test("writes the same case id every time for a legacy case", async () => {
    await withTempDir(async () => {
      // No `declaredId`: the case predates declared identity, so its id comes
      // from the platform row. Two exports must agree — a mint here would be a
      // new identity for a case that already has one, on every run.
      const first = await runExport({}, "--suite", "Billing smoke");
      assert.equal(first.exitCode, 0, first.stderr);
      const firstText = await readFile(JSON.parse(first.stdout).path, "utf8");

      const second = await runExport({}, "--suite", "Billing smoke", "--force");
      assert.equal(second.exitCode, 0, second.stderr);
      const secondText = await readFile(JSON.parse(second.stdout).path, "utf8");

      assert.equal(firstText, secondText);
      assert.match(firstText, /id: case_row_1/);
    });
  });

  test("prefers a declared id over the platform row id", async () => {
    await withTempDir(async () => {
      const run = await runExport(
        { cases: [{ declaredId: "c_declared" }] },
        "--suite",
        "Billing smoke"
      );
      assert.equal(run.exitCode, 0, run.stderr);
      const text = await readFile(JSON.parse(run.stdout).path, "utf8");
      assert.match(text, /id: c_declared/);
      assert.doesNotMatch(text, /case_row_1/);
    });
  });

  test("refuses a case whose ids are both unusable, rather than minting one", async () => {
    await withTempDir(async (dir) => {
      const run = await runExport(
        { cases: [{ id: "row id with spaces" }] },
        "--suite",
        "Billing smoke"
      );
      assert.equal(run.exitCode, 1);
      const payload = JSON.parse(run.stdout);
      assert.equal(payload.exported, false);
      assert.equal(payload.findings[0].code, "UNSUPPORTED_SUITE_EXPORT");
      assert.match(payload.findings[0].message, /never mints one/);
      assert.deepEqual(await readdir(dir), []);
    });
  });

  describe("refuses what it cannot represent, and writes nothing", () => {
    const UNSUPPORTED: Array<{
      label: string;
      state: { detail?: SuiteOverrides; cases?: CaseOverrides[] };
      pointer: string;
    }> = [
      {
        label: "several attached environments",
        state: {
          detail: {
            environment: { servers: [] },
            environmentIds: ["env-a", "env-b"],
          },
        },
        pointer: "environmentIds",
      },
      {
        label: "legacy servers AND attached environments",
        state: { detail: { environmentIds: ["env-a"] } },
        pointer: "environmentIds",
      },
      {
        label: "no execution model to write as defaults.model",
        state: { detail: { executionConfig: null } },
        pointer: "executionConfig",
      },
      {
        label: "a pinned sandbox image",
        state: {
          detail: {
            environment: {
              servers: ["billing"],
              computerEnvironment: { id: "img-1", name: "ubuntu" },
            },
          },
        },
        pointer: "environment.computerEnvironment",
      },
      {
        label: "no server selection at all",
        state: { detail: { environment: { servers: [] } } },
        pointer: "environment",
      },
      {
        label: "an iterations floor that raises a case",
        state: {
          detail: {
            settings: {
              minimumAccuracy: 80,
              minimumIterations: 9,
              matchOptions: null,
              checks: [],
              judge: { enabled: false, model: null },
            },
          },
        },
        pointer: "settings.minimumIterations",
      },
      {
        label: "non-default suite match options",
        state: {
          detail: {
            settings: {
              minimumAccuracy: 80,
              matchOptions: {
                toolCallOrder: "exact",
                extraToolCalls: 0,
                arguments: "exact",
              },
              checks: [],
              judge: { enabled: false, model: null },
            },
          },
        },
        pointer: "settings.matchOptions",
      },
      {
        label: "a compare-across-models case",
        state: {
          cases: [
            {
              models: [
                { model: "anthropic/claude-sonnet-4-6" },
                { model: "openai/gpt-5" },
              ],
            },
          ],
        },
        pointer: "cases[0].models",
      },
      {
        label: "cases that disagree about their provider",
        state: {
          cases: [
            { models: [{ model: "m", provider: "anthropic" }] },
            { id: "case_row_2", models: [{ model: "m", provider: "openai" }] },
          ],
        },
        pointer: "cases[1].models[0].provider",
      },
      {
        label: "a case that replaces the suite's checks",
        state: {
          cases: [
            { checks: { mode: "replace", list: [{ type: "noToolErrors" }] } },
          ],
        },
        pointer: "cases[0].checks",
      },
      {
        label: "a case that inherits AND carries its own checks",
        state: {
          cases: [
            { checks: { mode: "inherit", list: [{ type: "noToolErrors" }] } },
          ],
        },
        pointer: "cases[0].checks.list",
      },
      {
        label: "non-default case match options",
        state: {
          cases: [
            {
              matchOptions: {
                toolCallOrder: "exact",
                extraToolCalls: "unlimited",
                arguments: "partial",
              },
            },
          ],
        },
        pointer: "cases[0].matchOptions",
      },
      {
        label: "a suite with no cases",
        state: { cases: [] },
        pointer: "cases",
      },
      {
        label: "a case with no steps",
        state: { cases: [{ steps: [] }] },
        pointer: "cases[0].steps",
      },
      {
        label: "a suite check the predicate contract does not recognise",
        state: {
          detail: {
            settings: {
              minimumAccuracy: 80,
              matchOptions: null,
              checks: [{ type: "notAPredicate" }],
              judge: { enabled: false, model: null },
            },
          },
        },
        pointer: "cases[0].assertions[0].type",
      },
    ];

    for (const row of UNSUPPORTED) {
      test(row.label, async () => {
        await withTempDir(async (dir) => {
          const run = await runExport(row.state, "--suite", "Billing smoke");
          assert.equal(
            run.exitCode,
            1,
            `${row.label}: ${run.stdout}${run.stderr}`
          );
          const payload = JSON.parse(run.stdout);
          assert.equal(payload.exported, false);
          assert.equal(payload.path, null);
          const pointers = payload.findings.map(
            (entry: { pointer: string }) => entry.pointer
          );
          assert.ok(
            pointers.includes(row.pointer),
            `${row.label}: expected ${row.pointer}, got ${JSON.stringify(
              pointers
            )}`
          );
          for (const entry of payload.findings) {
            assert.equal(entry.code, "UNSUPPORTED_SUITE_EXPORT");
          }
          // Not "the command failed" — NOTHING was created. A partial file
          // plus a non-zero exit would satisfy the weaker assertion.
          assert.deepEqual(await readdir(dir), [], row.label);
        });
      });
    }
  });

  test("--format human names every reason it refused", async () => {
    await withTempDir(async (dir) => {
      const fixture = await startSuiteFixture({
        detail: suiteDetail({
          environment: { servers: [] },
          environmentIds: ["env-a", "env-b"],
        }),
        cases: [evalCase()],
      });
      try {
        const run = await captureProcessOutput(() =>
          main(
            [
              "node",
              "mcpjam",
              "cloud",
              "eval",
              "export",
              "--suite",
              "Billing smoke",
              "--api-key",
              "sk_test",
              "--api-url",
              fixture.baseUrl,
              "--format",
              "human",
            ],
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(run.result.exitCode, 1);
        assert.match(run.stdout, /Nothing was written/);
        assert.match(run.stdout, /UNSUPPORTED_SUITE_EXPORT environmentIds: /);
        assert.deepEqual(await readdir(dir), []);
      } finally {
        await fixture.close();
      }
    });
  });

  test("refuses a suite that serializes past the 1 MiB limit", async () => {
    await withTempDir(async (dir) => {
      // Nothing in the contract bounds a suite's total size: `expectedOutput`
      // is an unbounded string and a suite may hold 500 cases. So this is a
      // representable suite that does not fit a file, and the answer has to be
      // a refusal rather than the round-trip check's "report a CLI bug".
      const run = await runExport(
        { cases: [{ expectedOutput: "x".repeat(1_100_000) }] },
        "--suite",
        "Billing smoke"
      );
      assert.equal(run.exitCode, 1);
      const payload = JSON.parse(run.stdout);
      assert.equal(payload.exported, false);
      assert.equal(payload.path, null);
      assert.equal(payload.findings.length, 1);
      assert.equal(payload.findings[0].code, "UNSUPPORTED_SUITE_EXPORT");
      assert.match(payload.findings[0].message, /over the 1048576-byte limit/);
      assert.doesNotMatch(payload.findings[0].message, /bug in @mcpjam\/cli/);
      assert.deepEqual(await readdir(dir), []);
    });
  });

  test("refuses a suite whose cases did not fit one page", async () => {
    await withTempDir(async (dir) => {
      const run = await runExport(
        { nextCursor: "page-2" },
        "--suite",
        "Billing smoke"
      );
      assert.equal(run.exitCode, 2);
      assert.match(run.stderr, /SUITE_FILE_TRUNCATED/);
      assert.deepEqual(await readdir(dir), []);
    });
  });

  test("keeps per-case overrides that differ from the suite defaults", async () => {
    await withTempDir(async () => {
      const run = await runExport(
        {
          cases: [
            { iterations: 5 },
            {
              id: "case_row_2",
              title: "Refuses an out-of-window refund",
              iterations: 9,
              isNegative: true,
              expectedOutput: "outside the refund window",
              models: [{ model: "openai/gpt-5", provider: "openai" }],
            },
          ],
        },
        "--suite",
        "Billing smoke"
      );
      assert.equal(run.exitCode, 0, run.stderr);
      const loaded = loadEvalSuiteFile(
        await readFile(JSON.parse(run.stdout).path, "utf8")
      );
      assert.equal(loaded.ok, true);
      if (!loaded.ok) return;
      // Export writes dialect 1, whose count is spelled `repetitions`.
      assert.equal(loaded.authored.schemaVersion, "1");
      if (loaded.authored.schemaVersion !== "1") return;

      // The modal count is the suite default and the odd one out is explicit.
      assert.equal(loaded.authored.defaults.repetitions, 5);
      assert.equal(loaded.authored.cases[0].repetitions, undefined);
      assert.equal(loaded.authored.cases[1].repetitions, 9);
      assert.equal(loaded.authored.cases[1].isNegativeTest, true);
      assert.equal(
        loaded.authored.cases[1].expectedOutput,
        "outside the refund window"
      );
      assert.equal(loaded.authored.cases[1].model, "openai/gpt-5");
      assert.equal(loaded.authored.defaults.provider, "openai");

      // Resolution puts each case back on the count it was fetched with.
      assert.equal(loaded.resolved.cases[0].iterations, 5);
      assert.equal(loaded.resolved.cases[1].iterations, 9);
    });
  });

  test("writes the suite's checks onto every case as assertions", async () => {
    await withTempDir(async () => {
      const run = await runExport(
        {
          detail: {
            settings: {
              minimumAccuracy: 80,
              matchOptions: null,
              checks: [
                { type: "noToolErrors" },
                { type: "responseContains", needle: "refunded" },
              ],
              judge: { enabled: false, model: null },
            },
          },
        },
        "--suite",
        "Billing smoke"
      );
      assert.equal(run.exitCode, 0, run.stderr);
      const loaded = loadEvalSuiteFile(
        await readFile(JSON.parse(run.stdout).path, "utf8")
      );
      assert.equal(loaded.ok, true);
      if (!loaded.ok) return;
      assert.deepEqual(loaded.authored.cases[0].assertions, [
        { type: "noToolErrors" },
        { type: "responseContains", needle: "refunded" },
      ]);
    });
  });

  test("refuses to overwrite without --force, and replaces with it", async () => {
    await withTempDir(async (dir) => {
      const out = path.join(dir, "suite.yaml");
      await writeFile(out, "# do not clobber me\n", "utf8");

      const refused = await runExport(
        {},
        "--suite",
        "Billing smoke",
        "--out",
        out
      );
      assert.equal(refused.exitCode, 2);
      assert.match(refused.stderr, /--force/);
      assert.equal(await readFile(out, "utf8"), "# do not clobber me\n");

      const forced = await runExport(
        {},
        "--suite",
        "Billing smoke",
        "--out",
        out,
        "--force"
      );
      assert.equal(forced.exitCode, 0, forced.stderr);
      assert.match(await readFile(out, "utf8"), /schemaVersion: "1"/);
    });
  });

  test("--schema-version 2 writes the dialect-2 spellings, and the file reloads", async () => {
    await withTempDir(async (dir) => {
      const out = path.join(dir, "suite-v2.yaml");
      const run = await runExport(
        {
          cases: [
            { iterations: 5 },
            { id: "case_row_2", title: "Refuses twice", iterations: 9 },
          ],
        },
        "--suite",
        "Billing smoke",
        "--out",
        out,
        "--schema-version",
        "2"
      );
      assert.equal(run.exitCode, 0, run.stderr);
      const text = await readFile(out, "utf8");
      assert.match(text, /schemaVersion: "2"/);
      assert.match(text, /^  iterations: 5$/m);
      // The dialect-1 words never appear: the writer emits ONE dialect.
      assert.doesNotMatch(text, /repetitions/);
      assert.doesNotMatch(text, /^\s+checks:/m);

      const loaded = loadEvalSuiteFile(text);
      assert.equal(loaded.ok, true);
      if (!loaded.ok) return;
      assert.equal(loaded.authored.schemaVersion, "2");
      if (loaded.authored.schemaVersion !== "2") return;
      assert.equal(loaded.authored.defaults.iterations, 5);
      assert.equal(loaded.authored.cases[0].iterations, undefined);
      assert.equal(loaded.authored.cases[1].iterations, 9);
      assert.equal(loaded.resolved.cases[0].iterations, 5);
      assert.equal(loaded.resolved.cases[1].iterations, 9);
    });
  });

  test("--schema-version outside the dialects this build writes is a usage error", async () => {
    await withTempDir(async (dir) => {
      const out = path.join(dir, "suite.yaml");
      const run = await runExport(
        {},
        "--suite",
        "Billing smoke",
        "--out",
        out,
        "--schema-version",
        "3"
      );
      assert.equal(run.exitCode, 2);
      // `--format json` escapes the quotes in the message; match the words.
      assert.match(run.stderr, /--schema-version must be .*1.* or .*2/);
      assert.match(run.stderr, /USAGE_ERROR/);
    });
  });

  test("a failed write leaves the destination intact and no .tmp behind", async () => {
    await withTempDir(async (dir) => {
      // A non-empty DIRECTORY where the file should go. The temp file is
      // written and fsynced normally and then the `rename` onto it fails —
      // which is the branch that has to clean up after itself. Chmod would not
      // do: CI runs as root, and root writes through a read-only directory.
      const target = path.join(dir, "suite.yaml");
      const { mkdir } = await import("node:fs/promises");
      await mkdir(target);
      await writeFile(path.join(target, "keep.txt"), "untouched\n", "utf8");

      const run = await runExport(
        {},
        "--suite",
        "Billing smoke",
        "--out",
        target,
        "--force"
      );

      assert.notEqual(run.exitCode, 0, run.stdout);
      // The destination is exactly as it was...
      assert.deepEqual(await readdir(target), ["keep.txt"]);
      assert.equal(
        await readFile(path.join(target, "keep.txt"), "utf8"),
        "untouched\n"
      );
      // ...and the sibling temp file was removed rather than left behind.
      const leftovers = (await readdir(dir)).filter((name) =>
        name.endsWith(".tmp")
      );
      assert.deepEqual(leftovers, []);
    });
  });
});

// ── eval run --file ──────────────────────────────────────────────────────────

/** A refusal the fixture answers with, such as the per-key rate limit. */
type FixtureRefusal = {
  status: number;
  code: string;
  message: string;
  retryAfter?: string;
};

function refuse(
  res: { statusCode: number; setHeader(name: string, value: string): unknown; end(body: string): unknown },
  refusal: FixtureRefusal
): void {
  res.statusCode = refusal.status;
  if (refusal.retryAfter) res.setHeader("Retry-After", refusal.retryAfter);
  res.end(JSON.stringify({ code: refusal.code, message: refusal.message }));
}

const RATE_LIMITED: FixtureRefusal = {
  status: 429,
  code: "RATE_LIMITED",
  message: "API key rate limit exceeded. Slow down and retry.",
  retryAfter: "1",
};

function runFileArgv(baseUrl: string, ...args: string[]): string[] {
  return [
    "node",
    "mcpjam",
    "cloud",
    "eval",
    "run",
    ...args,
    "--api-key",
    "sk_test",
    "--api-url",
    baseUrl,
    "--format",
    "json",
  ];
}

function suiteFileWithCases(count: number): string {
  const cases = Array.from({ length: count }, (_, i) =>
    [
      `  - id: c_case_${i}`,
      `    title: Case ${i}`,
      `    steps:`,
      `      - id: step-${i}`,
      `        kind: prompt`,
      `        prompt: Do thing ${i}.`,
    ].join("\n")
  ).join("\n");
  return `schemaVersion: "1"
mode: agentWorkflow
reportingMode: standard
suite:
  id: s_bulk
  name: Bulk
target:
  servers:
    - name: billing
defaults:
  model: anthropic/claude-sonnet-4-6
  repetitions: 1
  passThreshold: 0.8
  validity: {}
cases:
${cases}
`;
}

/**
 * The `verdictPolicyDefaults` contract as `POST /eval-suites/from-file`
 * actually states it — see `mcpjam-inspector/server/routes/v1/evals.ts`, where
 * both objects are `.strict()`.
 *
 * Spelled out here rather than imported: the route lives in another workspace,
 * and a copy that drifts is still a far better guard than a fixture that
 * grades nothing. The keys are the whole point, so drift is visible.
 */
const VERDICT_POLICY_DEFAULT_KEYS = [
  "repetitions",
  "passThreshold",
  "validity",
] as const;
const VALIDITY_KEYS = [
  "minEligibleTrials",
  "minCompletionRate",
  "maxEvaluatorErrorRate",
] as const;

/**
 * `typeof [] === "object"`, so an array must be rejected explicitly. Without
 * this the guard accepted one: `Object.keys([])` is empty, so the unknown-key
 * loop below finds nothing to complain about and the body sails through — a
 * fixture LOOSER than the `z.object().strict()` it exists to mirror, which is
 * the same way this contract went unguarded in the first place.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateVerdictPolicyDefaults(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) {
    return "verdictPolicyDefaults: expected object";
  }
  for (const key of Object.keys(value)) {
    if (!(VERDICT_POLICY_DEFAULT_KEYS as readonly string[]).includes(key)) {
      return `verdictPolicyDefaults: Unrecognized key: "${key}"`;
    }
  }
  const validity = value.validity;
  if (validity === undefined) return undefined;
  if (!isPlainObject(validity)) {
    return "verdictPolicyDefaults.validity: expected object";
  }
  for (const key of Object.keys(validity)) {
    if (!(VALIDITY_KEYS as readonly string[]).includes(key)) {
      return `verdictPolicyDefaults.validity: Unrecognized key: "${key}"`;
    }
  }
  return undefined;
}

async function startFileRunFixture(options?: {
  existingCases?: Array<{ id: string; declaredId: string; title: string }>;
  /** What the hosted suite already holds, reported in the sync's answer. */
  storedSettings?: Record<string, unknown>;
  /**
   * Advertise eval vocabulary 2 from `GET /capabilities`. Omitted, the
   * fixture answers like a deployment that predates the negotiation: no
   * `vocabulary` block at all.
   */
  vocabulary?: 2;
  existingHosts?: Array<{
    id: string;
    name: string;
    servers?: string[];
  }>;
  environmentName?: string;
  /** Environments already attached to the suite, readable by id. */
  existingEnvironments?: Array<{ id: string; hostId: string }>;
  /**
   * Batch-create indexes to put in `failed` instead of `created`. Used to
   * assert CASE_SYNC_FAILED reports landed writes, not attempted totals.
   */
  failCreateIndexes?: readonly number[];
  failUpdates?: boolean | FixtureRefusal;
  failRun?: boolean | FixtureRefusal;
  /** The launch is refused for credits with this recovery. */
  runCreditRefusal?: Record<string, unknown>;
}): Promise<{
  baseUrl: string;
  authHeaders: string[];
  /** The `x-mcpjam-eval-vocabulary` header of every request, by path. */
  vocabularyHeaders: Array<{ path: string; value: string | undefined }>;
  fromFileBodies: unknown[];
  batchBodies: unknown[];
  /**
   * The QUERY STRING of each file-sync write. `declaredSuiteId` rides here,
   * never the body: these `/v1` bodies are strict on every Inspector that
   * predates the CI-owned lock, so a body field is a 400 against one that has
   * not been upgraded in lockstep with the CLI.
   */
  batchQueries: Record<string, string>[];
  updateBodies: unknown[];
  updateQueries: Record<string, string>[];
  deletedCaseIds: string[];
  suitePatches: unknown[];
  suitePatchQueries: Record<string, string>[];
  runBodies: unknown[];
  close: () => Promise<void>;
}> {
  const authHeaders: string[] = [];
  const vocabularyHeaders: Array<{ path: string; value: string | undefined }> =
    [];
  const fromFileBodies: unknown[] = [];
  const batchBodies: unknown[] = [];
  const batchQueries: Record<string, string>[] = [];
  const updateBodies: unknown[] = [];
  const updateQueries: Record<string, string>[] = [];
  const deletedCaseIds: string[] = [];
  const suitePatches: unknown[] = [];
  const suitePatchQueries: Record<string, string>[] = [];
  const runBodies: unknown[] = [];
  let environmentIds: string[] = (options?.existingEnvironments ?? []).map(
    (environment) => environment.id
  );
  let hosts: Array<{ id: string; name: string; servers?: string[] }> = [
    ...(options?.existingHosts ?? []),
  ];
  const casesByDeclaredId = new Map<
    string,
    { id: string; declaredId: string; title: string }
  >();
  for (const row of options?.existingCases ?? []) {
    casesByDeclaredId.set(row.declaredId, row);
  }
  const runsByKey = new Map<string, string>();
  let runCounter = 0;

  const server: Server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
    }
    authHeaders.push(req.headers.authorization ?? "");
    const url = new URL(req.url ?? "/", "http://fixture");
    res.setHeader("content-type", "application/json");
    const method = req.method ?? "GET";
    const vocabularyHeader = req.headers["x-mcpjam-eval-vocabulary"];
    vocabularyHeaders.push({
      path: url.pathname,
      value: Array.isArray(vocabularyHeader)
        ? vocabularyHeader[0]
        : vocabularyHeader,
    });

    if (url.pathname === "/api/v1/projects/proj-alpha/capabilities") {
      res.end(
        JSON.stringify({
          projectId: "proj-alpha",
          organizationId: "org-1",
          role: "owner",
          projectRole: "owner",
          surface: "api",
          features: {
            sandboxes: { enabled: false, mode: "off", enforced: false },
          },
          plan: null,
          ...(options?.vocabulary === 2
            ? {
                vocabulary: {
                  version: 2,
                  evaluatorKinds: ["assertion", "judge"],
                  assertionKinds: [],
                  fields: {
                    assertions: ["checks", "predicates"],
                    defaultAssertions: ["defaultPredicates", "checks"],
                    iterations: ["repetitions"],
                    legacyIterations: ["runs"],
                  },
                },
              }
            : {}),
          can: {},
        })
      );
      return;
    }

    if (url.pathname === "/api/v1/projects") {
      res.end(
        JSON.stringify({
          items: [
            {
              id: "proj-alpha",
              name: "Alpha",
              description: null,
              icon: null,
              organizationId: "org-1",
              visibility: null,
              createdAt: 1,
              updatedAt: 200,
            },
          ],
        })
      );
      return;
    }

    // The pre-launch check resolves the file's target servers even when no
    // case makes a deterministic call.
    if (url.pathname === "/api/v1/projects/proj-alpha/servers") {
      res.end(
        JSON.stringify({
          items: [
            {
              id: "srv_billing",
              projectId: "proj-alpha",
              name: "billing",
              enabled: true,
              transportType: "http",
              url: "https://example.test/billing",
              useOAuth: false,
              hasClientSecret: false,
              createdAt: 1,
              updatedAt: 2,
            },
          ],
        })
      );
      return;
    }

    // Every host and environment this fixture knows runs the one server.
    if (url.pathname === "/api/v1/projects/proj-alpha/hosts") {
      const hostIds = new Set([
        ...hosts.map((host) => host.id),
        ...(options?.existingEnvironments ?? []).map((env) => env.hostId),
      ]);
      res.end(
        JSON.stringify({
          items: [...hostIds].map((id) => ({ id, name: id })),
        })
      );
      return;
    }
    const hostMatch = url.pathname.match(
      /^\/api\/v1\/projects\/proj-alpha\/hosts\/([^/]+)$/
    );
    if (hostMatch) {
      res.end(
        JSON.stringify({
          id: decodeURIComponent(hostMatch[1]),
          config: { serverIds: ["srv_billing"] },
        })
      );
      return;
    }
    if (
      /^\/api\/v1\/projects\/proj-alpha\/environments\/[^/]+\/resolve$/.test(
        url.pathname
      )
    ) {
      res.end(
        JSON.stringify({
          environment: {
            id: "env-prod",
            name: options?.environmentName ?? "prod",
            revision: 1,
          },
          selectedServerIds: [],
          effectiveServerIds: ["srv_billing"],
          servers: [{ serverId: "srv_billing", name: "billing" }],
        })
      );
      return;
    }

    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-suites/from-file" &&
      method === "POST"
    ) {
      const body = raw ? JSON.parse(raw) : {};
      fromFileBodies.push(body);

      // Enforce the route's contract, do not just echo it back.
      //
      // This fixture used to accept any body, so the whole suite stayed green
      // while production refused EVERY hosted `eval run --file`: the uploader
      // sent the suite-file loader's RESOLVED validity, whose `coverage` union
      // is an in-memory representation the strict route validator rejects.
      // Recording the body without grading it is what let a wire-shape bug
      // ship behind passing tests, so the check lives here, where every
      // upload test pays for it.
      const rejection = validateVerdictPolicyDefaults(
        body.verdictPolicyDefaults
      );
      if (rejection) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            error: { code: "VALIDATION_ERROR", message: rejection },
          })
        );
        return;
      }

      res.statusCode = fromFileBodies.length === 1 ? 201 : 200;
      res.end(
        JSON.stringify({
          created: fromFileBodies.length === 1,
          suite: {
            id: "suite-file-1",
            declaredId: body.declaredSuiteId,
            name: body.name ?? "Billing smoke",
            description: null,
            projectId: "proj-alpha",
            environment: { servers: ["billing"], computerEnvironment: null },
            executionConfig: { model: body.defaultConfig?.modelId ?? "m" },
            hosts,
            environmentIds: [],
            settings: options?.storedSettings ?? {},
            schedule: {},
            createdAt: 1,
            updatedAt: 2,
          },
        })
      );
      return;
    }

    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-suites/suite-file-1/cases" &&
      method === "GET"
    ) {
      res.end(JSON.stringify({ items: [...casesByDeclaredId.values()] }));
      return;
    }

    if (
      url.pathname ===
        "/api/v1/projects/proj-alpha/eval-suites/suite-file-1/cases/batch" &&
      method === "POST"
    ) {
      const body = raw ? JSON.parse(raw) : {};
      batchBodies.push(body);
      batchQueries.push(Object.fromEntries(url.searchParams));
      const created: Array<{
        index: number;
        id: string;
        declaredId: string;
        title: string;
        replayed: boolean;
      }> = [];
      const failed: Array<{
        index: number;
        declaredId: string;
        code: string;
        message: string;
      }> = [];
      const failCreate = new Set(options?.failCreateIndexes ?? []);
      (body.cases as Array<{ id?: string; title: string }>).forEach(
        (testCase, index) => {
          const declaredId = testCase.id ?? `minted_${index}`;
          if (failCreate.has(index)) {
            failed.push({
              index,
              declaredId,
              code: "CREATE_FAILED",
              message: `fixture refused ${declaredId}`,
            });
            return;
          }
          const id = `row_${declaredId}`;
          casesByDeclaredId.set(declaredId, {
            id,
            declaredId,
            title: testCase.title,
          });
          created.push({
            index,
            id,
            declaredId,
            title: testCase.title,
            replayed: false,
          });
        }
      );
      res.statusCode = 201;
      res.end(JSON.stringify({ created, failed, duplicatePolicy: "block" }));
      return;
    }

    if (
      url.pathname.startsWith(
        "/api/v1/projects/proj-alpha/eval-suites/suite-file-1/cases/"
      ) &&
      method === "PATCH"
    ) {
      updateBodies.push(raw ? JSON.parse(raw) : {});
      updateQueries.push(Object.fromEntries(url.searchParams));
      if (options?.failUpdates) {
        if (typeof options.failUpdates === "object") {
          refuse(res, options.failUpdates);
          return;
        }
        res.statusCode = 500;
        res.end(
          JSON.stringify({
            error: { code: "UPDATE_FAILED", message: "fixture update failed" },
          })
        );
        return;
      }
      res.end(JSON.stringify({ id: "row_c_refund", title: "updated" }));
      return;
    }

    if (
      url.pathname.startsWith(
        "/api/v1/projects/proj-alpha/eval-suites/suite-file-1/cases/"
      ) &&
      method === "DELETE"
    ) {
      const caseId = url.pathname.split("/").pop() ?? "";
      deletedCaseIds.push(caseId);
      for (const [declaredId, row] of casesByDeclaredId) {
        if (row.id === caseId) {
          casesByDeclaredId.delete(declaredId);
          break;
        }
      }
      res.statusCode = 200;
      res.end(JSON.stringify({ id: caseId, deleted: true }));
      return;
    }

    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-suites" &&
      method === "GET"
    ) {
      res.end(
        JSON.stringify({
          items: [
            {
              id: "suite-file-1",
              name: "Billing smoke",
              projectId: "proj-alpha",
              createdAt: 1,
              updatedAt: 2,
              latestRun: null,
              totals: { passed: 0, failed: 0, runs: 0 },
              passRateTrend: [],
            },
          ],
        })
      );
      return;
    }

    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-suites/suite-file-1" &&
      method === "GET"
    ) {
      res.end(
        JSON.stringify({
          id: "suite-file-1",
          declaredId: "s_billing",
          name: "Billing smoke",
          description: null,
          projectId: "proj-alpha",
          environment: { servers: ["billing"] },
          executionConfig: { model: "anthropic/claude-sonnet-4-6" },
          hosts,
          environmentIds,
          settings: {},
          schedule: {},
          createdAt: 1,
          updatedAt: 2,
        })
      );
      return;
    }

    const attachedEnvironment = (options?.existingEnvironments ?? []).find(
      (environment) =>
        url.pathname ===
        `/api/v1/projects/proj-alpha/environments/${environment.id}`
    );
    if (attachedEnvironment && method === "GET") {
      res.end(
        JSON.stringify({
          id: attachedEnvironment.id,
          name: null,
          adhoc: true,
          hostId: attachedEnvironment.hostId,
        })
      );
      return;
    }

    if (
      url.pathname === "/api/v1/projects/proj-alpha/environments" &&
      method === "GET"
    ) {
      res.end(
        JSON.stringify({
          items: [
            {
              id: "env-prod",
              name: options?.environmentName ?? "prod",
              archived: false,
            },
          ],
        })
      );
      return;
    }

    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-suites/suite-file-1" &&
      method === "PATCH"
    ) {
      const body = raw ? JSON.parse(raw) : {};
      suitePatches.push(body);
      suitePatchQueries.push(Object.fromEntries(url.searchParams));
      if (Array.isArray(body.environmentIds)) {
        environmentIds = body.environmentIds;
      }
      if (Array.isArray(body.hosts)) {
        hosts = body.hosts.map(
          (host: { host: string; servers?: string[] }, index: number) => ({
            id: host.host,
            name: index === 0 ? "Claude Desktop" : host.host,
            ...(host.servers ? { servers: host.servers } : {}),
          })
        );
      }
      res.end(
        JSON.stringify({
          id: "suite-file-1",
          declaredId: "s_billing",
          name: "Billing smoke",
          description: null,
          projectId: "proj-alpha",
          environment: { servers: ["billing"] },
          executionConfig: { model: "anthropic/claude-sonnet-4-6" },
          hosts,
          environmentIds,
          settings: {},
          schedule: {},
          createdAt: 1,
          updatedAt: 2,
        })
      );
      return;
    }

    if (
      url.pathname === "/api/v1/projects/proj-alpha/eval-runs" &&
      method === "POST"
    ) {
      const body = raw ? JSON.parse(raw) : {};
      runBodies.push(body);
      if (options?.failRun) {
        if (typeof options.failRun === "object") {
          refuse(res, options.failRun);
          return;
        }
        res.statusCode = 503;
        res.end(
          JSON.stringify({
            error: { code: "SERVICE_UNAVAILABLE", message: "fixture offline" },
          })
        );
        return;
      }
      if (options?.runCreditRefusal) {
        res.statusCode = 403;
        res.end(
          JSON.stringify({
            code: "FORBIDDEN",
            message: "Out of credits.",
            details: { recovery: options.runCreditRefusal },
          })
        );
        return;
      }
      const key =
        typeof body.idempotencyKey === "string" ? body.idempotencyKey : "";
      let runId = runsByKey.get(key);
      const deduped = Boolean(runId);
      if (!runId) {
        runCounter += 1;
        runId = `run-file-${runCounter}`;
        if (key) runsByKey.set(key, runId);
      }
      res.statusCode = 202;
      res.end(
        JSON.stringify({
          runId,
          suiteId: "suite-file-1",
          status: "running",
          ...(deduped ? { deduped: true } : {}),
          caseUpsert: { committed: [], failed: [] },
          servers: [{ id: "srv-billing", name: "billing" }],
          environment: null,
        })
      );
      return;
    }

    // The stopped run a `--resume-from` launch reads before it writes.
    const stoppedRun =
      /^\/api\/v1\/projects\/proj-alpha\/eval-runs\/(run-[a-z]+)$/.exec(
        url.pathname
      );
    if (stoppedRun && method === "GET") {
      res.end(
        JSON.stringify({
          id: stoppedRun[1],
          suiteId: "suite-file-1",
          status: "failed",
          result: null,
          summary: null,
          source: "api",
          environment: null,
        })
      );
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: { message: `no route ${url.pathname}` } }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (typeof address === "string" || address === null) {
    throw new Error("fixture server did not bind a port");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}/api/v1`,
    authHeaders,
    vocabularyHeaders,
    fromFileBodies,
    batchBodies,
    batchQueries,
    updateBodies,
    updateQueries,
    deletedCaseIds,
    suitePatches,
    suitePatchQueries,
    runBodies,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      ),
  };
}

/**
 * The upload guard is the thing standing between us and shipping another wire
 * shape production refuses, so it gets its own tests rather than being trusted
 * because the suite around it is green. That trust is exactly what failed
 * before: the fixture recorded bodies without grading them, so every
 * suite-file test passed against a payload the route rejected outright.
 */
describe("eval export — which policy owns the threshold", () => {
  // A suite upgraded to verdict policy 2 keeps its legacy `defaultPassCriteria`
  // percent in storage: the platform's `updateTestSuite` types that argument
  // `v.optional(passCriteriaValidator)`, so the upgrade has no null to send and
  // cannot clear it. Nothing reads it once the suite is v2 — but export read it
  // and wrote it into the file as `defaults.passThreshold`, so a v2 suite whose
  // real threshold is 0.9 exported a file claiming 0.8.
  //
  // The API now reports `minimumAccuracy: null` on a v2 suite. Export reads the
  // v2 fraction directly, which is both the fix and the reason this does not
  // simply start refusing every v2 suite.
  const V2_SETTINGS = {
    minimumAccuracy: null,
    matchOptions: null,
    checks: [],
    judge: { enabled: false, model: null },
    policy: "v2",
    verdictPolicyVersion: 2,
    verdictPolicyDefaults: { repetitions: 5, passThreshold: 0.9 },
  };

  test("writes the default (0.7) for a legacy suite with no minimum accuracy", async () => {
    // Every new run of a suite with no threshold is stamped with
    // DEFAULT_SUITE_WIDE_THRESHOLD_PERCENT (70), so this is the threshold the
    // suite already runs at, not an invented one.
    await withTempDir(async () => {
      const run = await runExport(
        {
          detail: {
            settings: {
              minimumAccuracy: null,
              matchOptions: null,
              checks: [],
              judge: { enabled: false, model: null },
            },
          },
        },
        "--suite",
        "Billing smoke"
      );
      assert.equal(run.exitCode, 0, run.stderr);
      const reloaded = loadEvalSuiteFile(
        await readFile(JSON.parse(run.stdout).path, "utf8")
      );
      assert.equal(reloaded.ok, true);
      if (!reloaded.ok) return;
      assert.equal(reloaded.authored.defaults.passThreshold, 0.7);
    });
  });

  test("still refuses a legacy minimum accuracy that does not convert", async () => {
    await withTempDir(async () => {
      const run = await runExport(
        {
          detail: {
            settings: {
              minimumAccuracy: 150,
              matchOptions: null,
              checks: [],
              judge: { enabled: false, model: null },
            },
          },
        },
        "--suite",
        "Billing smoke"
      );
      assert.notEqual(run.exitCode, 0);
      assert.match(run.stdout + run.stderr, /settings\.minimumAccuracy/);
    });
  });

  test("writes a v2 suite's own passThreshold, not a converted percent", async () => {
    await withTempDir(async () => {
      const run = await runExport(
        { detail: { settings: V2_SETTINGS } },
        "--suite",
        "Billing smoke"
      );
      assert.equal(run.exitCode, 0, run.stderr);
      const reloaded = loadEvalSuiteFile(
        await readFile(JSON.parse(run.stdout).path, "utf8")
      );
      assert.equal(reloaded.ok, true);
      if (!reloaded.ok) return;
      assert.equal(reloaded.authored.defaults.passThreshold, 0.9);
    });
  });

  test("ignores a stale legacy percent left on a v2 suite", async () => {
    // The state an upgraded suite is actually in, if the API still reported the
    // dead column: 80 is the value export used to write, 0.9 is the live one.
    await withTempDir(async () => {
      const run = await runExport(
        { detail: { settings: { ...V2_SETTINGS, minimumAccuracy: 80 } } },
        "--suite",
        "Billing smoke"
      );
      assert.equal(run.exitCode, 0, run.stderr);
      const reloaded = loadEvalSuiteFile(
        await readFile(JSON.parse(run.stdout).path, "utf8")
      );
      assert.equal(reloaded.ok, true);
      if (!reloaded.ok) return;
      assert.equal(reloaded.authored.defaults.passThreshold, 0.9);
      assert.notEqual(reloaded.authored.defaults.passThreshold, 0.8);
    });
  });

  // A v2 suite whose own threshold is unreadable has NO threshold to export.
  // Falling back to `minimumAccuracy` there would write exactly the file this
  // change exists to prevent, so the v2 branch is fail-closed.
  const UNREADABLE_V2_THRESHOLDS: Array<[string, Record<string, unknown>]> = [
    ["missing", {}],
    ["not a number", { repetitions: 5, passThreshold: "0.9" }],
    ["outside [0,1]", { repetitions: 5, passThreshold: 90 }],
  ];

  for (const [label, defaults] of UNREADABLE_V2_THRESHOLDS) {
    test(`refuses a v2 suite whose passThreshold is ${label}, rather than exporting the legacy percent`, async () => {
      await withTempDir(async (dir) => {
        const run = await runExport(
          {
            detail: {
              settings: {
                ...V2_SETTINGS,
                // Present, and still not a stand-in: the platform stopped
                // reading it at upgrade.
                minimumAccuracy: 80,
                verdictPolicyDefaults: defaults,
              },
            },
          },
          "--suite",
          "Billing smoke"
        );

        assert.notEqual(run.exitCode, 0);
        assert.match(run.stderr + run.stdout, /passThreshold/);
        // Nothing written: a partial file plus a non-zero exit would pass a
        // weaker check.
        assert.deepEqual(
          await readdir(path.join(dir, ".mcpjam", "evals")).catch(() => []),
          []
        );
      });
    });
  }

  test("a legacy suite still converts its percent", async () => {
    await withTempDir(async () => {
      const run = await runExport({}, "--suite", "Billing smoke");
      assert.equal(run.exitCode, 0, run.stderr);
      const reloaded = loadEvalSuiteFile(
        await readFile(JSON.parse(run.stdout).path, "utf8")
      );
      assert.equal(reloaded.ok, true);
      if (!reloaded.ok) return;
      assert.equal(reloaded.authored.defaults.passThreshold, 0.8);
    });
  });
});

describe("the upload contract guard", () => {
  test("rejects the resolved validity shape the loader produces", () => {
    // The actual regression: `coverage` is emitted unconditionally by
    // `resolveEvalSuiteFile`, and the route is strict.
    assert.match(
      String(
        validateVerdictPolicyDefaults({
          repetitions: 5,
          passThreshold: 0.8,
          validity: {
            coverage: {
              kind: "allConfiguredTrialsAttempted",
              minGradeableTrials: 1,
            },
            minCompletionRate: 0.8,
            maxEvaluatorErrorRate: 0.1,
          },
        })
      ),
      /Unrecognized key: "coverage"/
    );
  });

  test("accepts the authored shape, with and without minEligibleTrials", () => {
    assert.equal(
      validateVerdictPolicyDefaults({
        repetitions: 5,
        passThreshold: 0.8,
        validity: { minCompletionRate: 0.8, maxEvaluatorErrorRate: 0.1 },
      }),
      undefined
    );
    assert.equal(
      validateVerdictPolicyDefaults({
        repetitions: 5,
        passThreshold: 0.8,
        validity: {
          minEligibleTrials: 3,
          minCompletionRate: 0.8,
          maxEvaluatorErrorRate: 0.1,
        },
      }),
      undefined
    );
  });

  test("rejects arrays, which a bare typeof-object check lets through", () => {
    // `Object.keys([])` is empty, so an array passes an unknown-key sweep
    // unchallenged. A guard looser than the `z.object().strict()` it mirrors
    // is how the contract went unprotected to begin with.
    assert.match(
      String(validateVerdictPolicyDefaults([])),
      /verdictPolicyDefaults: expected object/
    );
    assert.match(
      String(
        validateVerdictPolicyDefaults({
          repetitions: 5,
          passThreshold: 0.8,
          validity: [],
        })
      ),
      /verdictPolicyDefaults.validity: expected object/
    );
  });

  test("rejects null, and allows the whole block to be omitted", () => {
    assert.match(
      String(validateVerdictPolicyDefaults(null)),
      /verdictPolicyDefaults: expected object/
    );
    assert.equal(validateVerdictPolicyDefaults(undefined), undefined);
  });
});

const BUY_CREDITS_RECOVERY = {
  version: 1,
  reason: "allowance_exhausted",
  action: "buy_credits",
  actor: "caller",
  url: "https://app.mcpjam.com/billing",
};

describe("eval run --file", () => {
  test("invalid file exits 2 after auth and creates no run", async () => {
    const fixture = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(
          file,
          VALID_SUITE_FILE.replace("id: c_refund", 'id: "not a valid id"'),
          "utf8"
        );
        const recorder = createRecordingClient();
        const statePath = await createStatePath();
        const run = await captureProcessOutput(() =>
          main(runFileArgv(fixture.baseUrl, "--file", file), {
            telemetry: {
              statePath,
              env: cleanTelemetryEnv(),
              createId: () => "11111111-1111-4111-8111-111111111111",
              createClient: recorder.createClient,
            },
          })
        );
        const commands = recorder.events.filter((e) => e.event === "cli_command");
        assert.equal(commands.length, 1);
        assert.equal(commands[0].properties.error_code, "SUITE_FILE_INVALID");
        assert.ok(!JSON.stringify(commands).includes(file));
        assert.equal(run.result.exitCode, 2, run.stderr);
        assert.ok(
          fixture.authHeaders.length > 0,
          "auth request must arrive first"
        );
        assert.equal(fixture.fromFileBodies.length, 0);
        assert.equal(fixture.runBodies.length, 0);
        assert.match(run.stderr, /SUITE_FILE_INVALID/);
      });
    } finally {
      await fixture.close();
    }
  });

  test("code evaluators, scripts and grading settings sync only when the file declares them", async () => {
    for (const [text, expected] of [
      [
        CODE_GRADING_SUITE_FILE,
        {
          codeEvaluators: [
            {
              id: "totals",
              fileName: "check_totals.py",
              script: "print(1)",
              role: "required",
            },
          ],
          scripts: { iterationSetup: "echo seed" },
          grading: { files: ["/home/user/report.json"] },
        },
      ],
      // Not even `null`: an Inspector older than this CLI refuses unknown keys.
      [VALID_SUITE_FILE, {}],
    ] as const) {
      const fixture = await startFileRunFixture();
      try {
        await withTempDir(async (dir) => {
          const file = path.join(dir, "suite.yaml");
          await writeFile(file, text, "utf8");
          const run = await captureProcessOutput(() =>
            main(
              runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
              { telemetry: telemetryDisabled }
            )
          );
          assert.equal(run.result.exitCode, 0, run.stderr);
          assert.equal(fixture.fromFileBodies.length, 1);
          const synced = fixture.fromFileBodies[0] as Record<string, unknown>;
          for (const key of ["codeEvaluators", "scripts", "grading"]) {
            assert.deepEqual(
              synced[key],
              (expected as Record<string, unknown>)[key],
              key
            );
          }
        });
      } finally {
        await fixture.close();
      }
    }
  });

  test("a second sync clears what the file no longer declares, when the Inspector reports it", async () => {
    const fixture = await startFileRunFixture({
      storedSettings: {
        codeEvaluators: [
          { id: "old", fileName: "old.sh", script: "true", role: "advisory" },
        ],
        scripts: null,
        grading: { network: "web" },
      },
    });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        assert.equal(fixture.fromFileBodies.length, 2);
        const cleared = fixture.fromFileBodies[1] as Record<string, unknown>;
        assert.equal(cleared.declaredSuiteId, "s_billing");
        assert.equal(cleared.codeEvaluators, null);
        assert.equal(cleared.grading, null);
        // Nothing stored, nothing to clear.
        assert.equal("scripts" in cleared, false);
      });
    } finally {
      await fixture.close();
    }
  });

  test("valid file creates one run with the declared ids", async () => {
    const fixture = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const expectedHash = sha256HexOfBuffer(Buffer.from(VALID_SUITE_FILE));
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            {
              telemetry: telemetryDisabled,
            }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        assert.equal(fixture.fromFileBodies.length, 1);
        const synced = fixture.fromFileBodies[0] as Record<string, unknown>;
        assert.equal(synced.declaredSuiteId, "s_billing");
        assert.equal(synced.sourceHash, expectedHash);
        assert.deepEqual(synced.defaultConfig, {
          modelId: "anthropic/claude-sonnet-4-6",
        });
        assert.equal(fixture.batchBodies.length, 1);
        const batch = fixture.batchBodies[0] as {
          cases: Array<{ id: string }>;
          declaredSuiteId?: string;
        };
        assert.equal(batch.cases[0].id, "c_refund");
        // A suite with a declared id is CI-owned and refuses case writes; the
        // sync is the exception, and this marker is how it says so. Without it
        // the platform refuses and nothing this file declares ever lands.
        //
        // On the QUERY STRING, never the body: these bodies are strict on every
        // Inspector that predates the lock, so a body field would be a 400
        // against one older than this CLI — and the CLI is a published package
        // upgraded on its own schedule.
        assert.equal(fixture.batchQueries[0]?.declaredSuiteId, "s_billing");
        assert.equal(batch.declaredSuiteId, undefined);
        // One marker for the batch, never one per case.
        assert.equal(
          (batch.cases[0] as Record<string, unknown>).declaredSuiteId,
          undefined
        );
        assert.equal(fixture.runBodies.length, 1);
        const launched = fixture.runBodies[0] as Record<string, unknown>;
        assert.equal(launched.suiteId, "suite-file-1");
        assert.equal(launched.sourceHash, expectedHash);
        assert.equal(typeof launched.idempotencyKey, "string");
        assert.deepEqual(launched.caseIds, ["row_c_refund"]);
        const payload = JSON.parse(run.stdout);
        assert.equal(payload.outcome, "started");
        assert.equal(payload.runId, "run-file-1");
        assert.equal(payload.idempotencyKey, launched.idempotencyKey);
      });
    } finally {
      await fixture.close();
    }
  });

  test("--mode frozen launches the file's run frozen", async () => {
    const fixture = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(
              fixture.baseUrl,
              "--file",
              file,
              "--project",
              "Alpha",
              "--mode",
              "frozen"
            ),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        const launched = fixture.runBodies[0] as Record<string, unknown>;
        assert.equal(launched.mode, "frozen");
      });
    } finally {
      await fixture.close();
    }
  });

  test("sends authored execution config and launches attached hosts", async () => {
    const fixture = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        const configured = VALID_SUITE_FILE.replace(
          "target:\n  servers:\n    - name: billing\n",
          "target:\n  servers:\n    - name: billing\n  hosts:\n    - id: h1\n      name: Claude Desktop\n      servers:\n        - id: srv_billing\n          name: billing\n"
        ).replace(
          "  model: anthropic/claude-sonnet-4-6\n",
          "  model: anthropic/claude-sonnet-4-6\n  systemPrompt: Be terse.\n  temperature: 0.2\n"
        );
        await writeFile(file, configured, "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        const synced = fixture.fromFileBodies[0] as {
          defaultConfig: Record<string, unknown>;
        };
        assert.deepEqual(synced.defaultConfig, {
          modelId: "anthropic/claude-sonnet-4-6",
          systemPrompt: "Be terse.",
          temperature: 0.2,
        });
        // The suite is CI-owned by virtue of its declared id, so the file's own
        // write has to name that id or the platform refuses it — on the QUERY
        // STRING, because these bodies are strict on every Inspector older than
        // the lock and a body field would be a 400 there.
        assert.deepEqual(fixture.suitePatchQueries[0], {
          declaredSuiteId: "s_billing",
        });
        assert.deepEqual(fixture.suitePatches, [
          {
            hosts: [
              {
                host: "h1",
                servers: ["srv_billing"],
              },
            ],
          },
        ]);
        assert.equal(
          (fixture.runBodies[0] as { namedHostId?: string }).namedHostId,
          "h1"
        );
      });
    } finally {
      await fixture.close();
    }
  });

  test("a client attached through an unnamed environment launches on its first run", async () => {
    const fixture = await startFileRunFixture({
      existingEnvironments: [{ id: "env-unnamed", hostId: "client-codex" }],
    });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(
              fixture.baseUrl,
              "--file",
              file,
              "--project",
              "Alpha",
              "--client",
              "client-codex"
            ),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        assert.doesNotMatch(run.stderr, /no attached hosts/);
        const body = fixture.runBodies[0] as Record<string, unknown>;
        assert.equal(body.environmentId, "env-unnamed");
        assert.equal(body.namedHostId, undefined);
      });
    } finally {
      await fixture.close();
    }
  });

  test("an explicit host target does not replace the file's host attachments", async () => {
    const fixture = await startFileRunFixture({
      existingHosts: [{ id: "h-existing", name: "Existing Host" }],
    });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        const configured = VALID_SUITE_FILE.replace(
          "target:\n  servers:\n    - name: billing\n",
          "target:\n  servers:\n    - name: billing\n  hosts:\n    - id: h-file\n      name: File Host\n"
        );
        await writeFile(file, configured, "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(
              fixture.baseUrl,
              "--file",
              file,
              "--project",
              "Alpha",
              "--host",
              "h-existing"
            ),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        assert.deepEqual(fixture.suitePatches, []);
        assert.equal(
          (fixture.runBodies[0] as { namedHostId?: string }).namedHostId,
          "h-existing"
        );
      });
    } finally {
      await fixture.close();
    }
  });

  test("same file twice with one idempotency key starts exactly one run", async () => {
    const fixture = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const argv = runFileArgv(
          fixture.baseUrl,
          "--file",
          file,
          "--project",
          "Alpha",
          "--idempotency-key",
          "file-key-1"
        );
        const first = await captureProcessOutput(() =>
          main(argv, { telemetry: telemetryDisabled })
        );
        const second = await captureProcessOutput(() =>
          main(argv, { telemetry: telemetryDisabled })
        );
        assert.equal(first.result.exitCode, 0, first.stderr);
        assert.equal(second.result.exitCode, 0, second.stderr);
        assert.equal(fixture.runBodies.length, 2);
        const ids = [first, second].map(
          (entry) => JSON.parse(entry.stdout).runId
        );
        assert.deepEqual(ids, ["run-file-1", "run-file-1"]);
        assert.equal(JSON.parse(first.stdout).targets[0].deduped, undefined);
        assert.equal(JSON.parse(second.stdout).targets[0].deduped, true);
        assert.match(
          second.stderr,
          /Eval idempotency key: file-key-1/
        );
        assert.equal(
          (fixture.runBodies[0] as { idempotencyKey: string }).idempotencyKey,
          "file-key-1"
        );
        assert.equal(fixture.updateBodies.length, 1);
        const updated = fixture.updateBodies[0] as Record<string, unknown>;
        assert.equal(updated.id, undefined);
        assert.equal(updated.title, "Refunds a duplicate charge");
        assert.equal(updated.isNegative, false);
        assert.equal(updated.checks, null);
        // The update door needs the same marker the create door does, in the
        // same place: the query string.
        assert.equal(fixture.updateQueries[0]?.declaredSuiteId, "s_billing");
        assert.equal(updated.declaredSuiteId, undefined);
      });
    } finally {
      await fixture.close();
    }
  });

  test("same file twice without a retry key starts two separate runs", async () => {
    const fixture = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const argv = runFileArgv(
          fixture.baseUrl,
          "--file",
          file,
          "--project",
          "Alpha"
        );
        const first = await captureProcessOutput(() =>
          main(argv, { telemetry: telemetryDisabled })
        );
        const second = await captureProcessOutput(() =>
          main(argv, { telemetry: telemetryDisabled })
        );
        const firstReceipt = JSON.parse(first.stdout);
        const secondReceipt = JSON.parse(second.stdout);
        assert.equal(first.result.exitCode, 0, first.stderr);
        assert.equal(second.result.exitCode, 0, second.stderr);
        assert.equal(firstReceipt.runId, "run-file-1");
        assert.equal(secondReceipt.runId, "run-file-2");
        assert.notEqual(
          firstReceipt.idempotencyKey,
          secondReceipt.idempotencyKey
        );
        assert.equal(fixture.runBodies.length, 2);
        assert.match(
          first.stderr,
          new RegExp(`Eval idempotency key: ${firstReceipt.idempotencyKey}`)
        );
        assert.match(
          second.stderr,
          new RegExp(`Eval idempotency key: ${secondReceipt.idempotencyKey}`)
        );
      });
    } finally {
      await fixture.close();
    }
  });

  test("launch errors carry the retry key in JSON details and copy", async () => {
    const fixture = await startFileRunFixture({ failRun: true });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            { telemetry: telemetryDisabled }
          )
        );
        assert.notEqual(run.result.exitCode, 0);
        const errorLine = run.stderr
          .split("\n")
          .find((line) => line.startsWith("{"));
        assert.ok(errorLine, run.stderr);
        const payload = JSON.parse(errorLine);
        const key = (fixture.runBodies[0] as { idempotencyKey: string })
          .idempotencyKey;
        assert.equal(payload.error.details.idempotencyKey, key);
        assert.match(payload.error.message, new RegExp(key));
        assert.match(run.stderr, new RegExp(`Eval idempotency key: ${key}`));
      });
    } finally {
      await fixture.close();
    }
  });

  test("a launch refused for credits exits 6 with its recovery and resume", async () => {
    const fixture = await startFileRunFixture({
      runCreditRefusal: BUY_CREDITS_RECOVERY,
    });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(run.result.exitCode, 6, run.stderr);
        const payload = JSON.parse(run.stdout);
        assert.deepEqual(payload.creditRecovery, BUY_CREDITS_RECOVERY);
        const key = (fixture.runBodies[0] as { idempotencyKey: string })
          .idempotencyKey;
        assert.match(
          payload.resumeCommand,
          new RegExp(`--idempotency-key ${key} --resume$`)
        );
      });
    } finally {
      process.exitCode = 0;
      await fixture.close();
    }
  });

  test("a refused --file - launch resumes on its suite with only the cases it ran", async () => {
    const fixture = await startFileRunFixture({
      existingCases: [
        { id: "row_c_refund", declaredId: "c_refund", title: "Refunds" },
        { id: "row_c_parked", declaredId: "c_parked", title: "Parked" },
      ],
      runCreditRefusal: BUY_CREDITS_RECOVERY,
    });
    try {
      const run = await runCli(
        [
          "cloud",
          "eval",
          "run",
          "--file",
          "-",
          "--project",
          "Alpha",
          "--api-key",
          "sk_test",
          "--api-url",
          fixture.baseUrl,
          "--format",
          "json",
        ],
        `${VALID_SUITE_FILE}  - id: c_parked\n    title: Parked\n    disabled: true\n    steps:\n      - id: step-1\n        kind: prompt\n        prompt: Parked for now.\n`
      );
      assert.equal(run.exitCode, 6, run.stderr);
      const key = (fixture.runBodies[0] as { idempotencyKey: string })
        .idempotencyKey;
      assert.equal(
        JSON.parse(run.stdout).resumeCommand,
        `mcpjam cloud eval run --suite suite-file-1 --project proj-alpha --require-no-attachments --case row_c_refund --idempotency-key ${key} --resume`
      );
    } finally {
      await fixture.close();
    }
  });

  test("a refused --file - resume is still blocked and sends no file cases", async () => {
    const fixture = await startFileRunFixture({
      runCreditRefusal: BUY_CREDITS_RECOVERY,
    });
    try {
      const run = await runCli(
        [
          "cloud",
          "eval",
          "run",
          "--file",
          "-",
          "--project",
          "Alpha",
          "--resume-from",
          "run-original",
          "--api-key",
          "sk_test",
          "--api-url",
          fixture.baseUrl,
          "--format",
          "json",
        ],
        VALID_SUITE_FILE
      );
      assert.equal(run.exitCode, 6, run.stderr);
      const launched = fixture.runBodies[0] as Record<string, unknown>;
      assert.equal(launched.resumeFromRunId, "run-original");
      assert.equal(launched.caseIds, undefined);
      const payload = JSON.parse(run.stdout);
      assert.equal(payload.stillBlocked, true);
      assert.equal(payload.resumeCommand, undefined);
    } finally {
      await fixture.close();
    }
  });

  test("a resume from a file leaves the case choice to the stopped run", async () => {
    const fixture = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(
              fixture.baseUrl,
              "--file",
              file,
              "--project",
              "Alpha",
              "--resume-from",
              "run-stopped"
            ),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        const launched = fixture.runBodies[0] as Record<string, unknown>;
        assert.equal(launched.resumeFromRunId, "run-stopped");
        assert.equal(launched.caseIds, undefined);
      });
    } finally {
      await fixture.close();
    }
  });

  test("a resume from a file runs on the source target, not the file's host", async () => {
    const fixture = await startFileRunFixture({
      existingHosts: [{ id: "h-file", name: "File Host" }],
    });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(
          file,
          VALID_SUITE_FILE.replace(
            "target:\n  servers:\n    - name: billing\n",
            "target:\n  servers:\n    - name: billing\n  hosts:\n    - id: h-file\n      name: File Host\n"
          ),
          "utf8"
        );
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(
              fixture.baseUrl,
              "--file",
              file,
              "--project",
              "Alpha",
              "--resume-from",
              "run-stopped"
            ),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        assert.deepEqual(fixture.suitePatches, []);
        const launched = fixture.runBodies[0] as Record<string, unknown>;
        assert.equal(launched.resumeFromRunId, "run-stopped");
        assert.equal(launched.namedHostId, undefined);
      });
    } finally {
      await fixture.close();
    }
  });

  test("--case with --resume-from is refused before the suite is written", async () => {
    const fixture = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(
              fixture.baseUrl,
              "--file",
              file,
              "--project",
              "Alpha",
              "--case",
              "c_refund",
              "--resume-from",
              "run-stopped"
            ),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(run.result.exitCode, 2, run.stderr);
        assert.deepEqual(fixture.fromFileBodies, []);
        assert.deepEqual(fixture.runBodies, []);
      });
    } finally {
      await fixture.close();
    }
  });

  test("a rate-limited launch keeps its code and when to retry", async () => {
    const fixture = await startFileRunFixture({ failRun: RATE_LIMITED });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            { telemetry: telemetryDisabled }
          )
        );
        assert.notEqual(run.result.exitCode, 0);
        const errorLine = run.stderr
          .split("\n")
          .find((line) => line.startsWith("{"));
        assert.ok(errorLine, run.stderr);
        const payload = JSON.parse(errorLine) as {
          error: {
            code: string;
            message: string;
            details: {
              idempotencyKey: string;
              refusal?: { retryAfterSeconds?: number };
            };
          };
        };
        // It used to arrive as INTERNAL_ERROR, which no script can retry on.
        assert.equal(payload.error.code, "RATE_LIMITED");
        assert.equal(payload.error.details.refusal?.retryAfterSeconds, 1);
        const key = (fixture.runBodies[0] as { idempotencyKey: string })
          .idempotencyKey;
        assert.equal(payload.error.details.idempotencyKey, key);
        assert.match(payload.error.message, new RegExp(key));
      });
    } finally {
      await fixture.close();
    }
  });

  test("human output says when an explicit retry key reused a run", async () => {
    const fixture = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const argv = runFileArgv(
          fixture.baseUrl,
          "--file",
          file,
          "--project",
          "Alpha",
          "--idempotency-key",
          "human-replay-key"
        );
        const formatIndex = argv.lastIndexOf("--format");
        argv[formatIndex + 1] = "human";
        await captureProcessOutput(() =>
          main(argv, { telemetry: telemetryDisabled })
        );
        const replay = await captureProcessOutput(() =>
          main(argv, { telemetry: telemetryDisabled })
        );
        assert.equal(replay.result.exitCode, 0, replay.stderr);
        assert.match(
          replay.stderr,
          /Reused existing eval run run-file-1 \(idempotency key replay\)/
        );
        assert.match(
          replay.stderr,
          /Eval idempotency key: human-replay-key/
        );
      });
    } finally {
      await fixture.close();
    }
  });

  test("repetitions: 50 is refused naming the hosted cap of 10", async () => {
    const fixture = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(
          file,
          VALID_SUITE_FILE.replace("repetitions: 5", "repetitions: 50"),
          "utf8"
        );
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            {
              telemetry: telemetryDisabled,
            }
          )
        );
        assert.equal(run.result.exitCode, 2, run.stderr);
        assert.match(run.stderr, /REPETITIONS_CAP/);
        assert.match(run.stderr, /10/);
        assert.equal(fixture.fromFileBodies.length, 0);
        assert.equal(fixture.runBodies.length, 0);
      });
    } finally {
      await fixture.close();
    }
  });

  test("250-case file uploads in three batches", async () => {
    const fixture = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, suiteFileWithCases(250), "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            {
              telemetry: telemetryDisabled,
            }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        assert.equal(fixture.batchBodies.length, 3);
        const sizes = fixture.batchBodies.map(
          (body) => (body as { cases: unknown[] }).cases.length
        );
        assert.deepEqual(sizes, [100, 100, 50]);
      });
    } finally {
      await fixture.close();
    }
  });

  test("JSON receipt marks an explicit-key replay as deduped", async () => {
    const fixture = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const argv = runFileArgv(
          fixture.baseUrl,
          "--file",
          file,
          "--project",
          "Alpha",
          "--idempotency-key",
          "stable-json"
        );
        const first = await captureProcessOutput(() =>
          main(argv, { telemetry: telemetryDisabled })
        );
        const second = await captureProcessOutput(() =>
          main(argv, { telemetry: telemetryDisabled })
        );
        assert.equal(first.result.exitCode, 0, first.stderr);
        assert.equal(second.result.exitCode, 0, second.stderr);
        const firstReceipt = JSON.parse(first.stdout);
        const secondReceipt = JSON.parse(second.stdout);
        assert.equal(firstReceipt.runId, secondReceipt.runId);
        assert.equal(firstReceipt.targets[0].deduped, undefined);
        assert.equal(secondReceipt.targets[0].deduped, true);
        assert.equal(secondReceipt.idempotencyKey, "stable-json");
      });
    } finally {
      await fixture.close();
    }
  });

  test("create-API JSON on eval run --file points at eval create --file", async () => {
    const fixture = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "create.json");
        await writeFile(
          file,
          JSON.stringify({
            name: "Authored smoke",
            cases: [
              {
                title: "echo",
                steps: [{ id: "s1", kind: "prompt", prompt: "hi" }],
              },
            ],
          }),
          "utf8"
        );
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            {
              telemetry: telemetryDisabled,
            }
          )
        );
        assert.equal(run.result.exitCode, 2, run.stderr);
        assert.match(run.stderr, /eval create --file/);
        assert.equal(fixture.fromFileBodies.length, 0);
        assert.equal(fixture.runBodies.length, 0);
      });
    } finally {
      await fixture.close();
    }
  });

  test("a disabled case with a passThreshold override does not refuse the run", async () => {
    const fixture = await startFileRunFixture({
      existingCases: [
        { id: "row_c_refund", declaredId: "c_refund", title: "Refunds" },
        { id: "row_c_parked", declaredId: "c_parked", title: "Parked" },
      ],
    });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(
          file,
          `${VALID_SUITE_FILE}  - id: c_parked\n    title: Parked\n    disabled: true\n    passThreshold: 0.95\n    steps:\n      - id: step-1\n        kind: prompt\n        prompt: Parked for now.\n`,
          "utf8"
        );
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            {
              telemetry: telemetryDisabled,
            }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        assert.equal(fixture.runBodies.length, 1);
        const launched = fixture.runBodies[0] as { caseIds: string[] };
        assert.deepEqual(launched.caseIds, ["row_c_refund"]);
      });
    } finally {
      await fixture.close();
    }
  });

  test("CASE_SYNC_FAILED reports landed writes, not attempted totals", async () => {
    const fixture = await startFileRunFixture({
      failCreateIndexes: [1],
    });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, suiteFileWithCases(2), "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            {
              telemetry: telemetryDisabled,
            }
          )
        );
        assert.equal(run.result.exitCode, 2, run.stderr);
        assert.match(run.stderr, /CASE_SYNC_FAILED/);
        const jsonLine = run.stderr
          .split("\n")
          .reverse()
          .find((line) => line.startsWith("{"));
        assert.ok(jsonLine, run.stderr);
        const payload = JSON.parse(jsonLine) as {
          error: {
            details: { created: number; updated: number; deleted: number };
          };
        };
        assert.equal(payload.error.details.created, 1);
        assert.equal(payload.error.details.updated, 0);
        assert.equal(payload.error.details.deleted, 0);
        assert.equal(fixture.runBodies.length, 0);
      });
    } finally {
      await fixture.close();
    }
  });

  test("CASE_SYNC_FAILED counts only updates that landed", async () => {
    const fixture = await startFileRunFixture({
      existingCases: [
        { id: "row_c_refund", declaredId: "c_refund", title: "Refunds" },
      ],
      failUpdates: true,
    });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            {
              telemetry: telemetryDisabled,
            }
          )
        );
        assert.equal(run.result.exitCode, 2, run.stderr);
        assert.match(run.stderr, /CASE_SYNC_FAILED/);
        const jsonLine = run.stderr
          .split("\n")
          .reverse()
          .find((line) => line.startsWith("{"));
        assert.ok(jsonLine, run.stderr);
        const payload = JSON.parse(jsonLine) as {
          error: { details: { created: number; updated: number } };
        };
        assert.equal(payload.error.details.created, 0);
        assert.equal(payload.error.details.updated, 0);
        assert.equal(fixture.runBodies.length, 0);
      });
    } finally {
      await fixture.close();
    }
  });

  test("a sync the platform rate-limited is not an invalid suite file", async () => {
    const fixture = await startFileRunFixture({
      existingCases: [
        { id: "row_c_refund", declaredId: "c_refund", title: "Refunds" },
      ],
      failUpdates: RATE_LIMITED,
    });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(
              fixture.baseUrl,
              "--file",
              file,
              "--project",
              "Alpha",
              "--wait"
            ),
            { telemetry: telemetryDisabled }
          )
        );
        // 4, the setup failure the --wait table names for a rate limit; never
        // 2, which tells CI the file itself needs fixing.
        assert.equal(run.result.exitCode, 4, run.stderr);
        const jsonLine = run.stderr
          .split("\n")
          .reverse()
          .find((line) => line.startsWith("{"));
        assert.ok(jsonLine, run.stderr);
        const payload = JSON.parse(jsonLine) as {
          error: {
            code: string;
            message: string;
            details: { retryable?: boolean; failed: Array<{ rateLimited?: boolean }> };
          };
        };
        assert.equal(payload.error.code, "CASE_SYNC_FAILED");
        assert.equal(payload.error.details.retryable, true);
        assert.equal(payload.error.details.failed[0]?.rateLimited, true);
        assert.match(payload.error.message, /retry in a moment/);
        assert.equal(fixture.runBodies.length, 0);
      });
    } finally {
      await fixture.close();
    }
  });

  test("a per-case passThreshold override is uploaded, not silently dropped", async () => {
    const fixture = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(
          file,
          VALID_SUITE_FILE.replace(
            "    title: Refunds a duplicate charge",
            "    passThreshold: 0.95\n    title: Refunds a duplicate charge"
          ),
          "utf8"
        );
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            {
              telemetry: telemetryDisabled,
            }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        const batch = fixture.batchBodies[0] as {
          cases: Array<{ passThreshold?: number; repetitions?: number }>;
        };
        assert.equal(batch.cases[0].passThreshold, 0.95);
        assert.equal(fixture.runBodies.length, 1);
      });
    } finally {
      await fixture.close();
    }
  });

  test("a later file deletes a case that is no longer enabled", async () => {
    const fixture = await startFileRunFixture({
      existingCases: [
        { id: "row_c_refund", declaredId: "c_refund", title: "Refunds" },
        { id: "row_c_stale", declaredId: "c_stale", title: "Removed" },
      ],
    });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            {
              telemetry: telemetryDisabled,
            }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        assert.deepEqual(fixture.deletedCaseIds, ["row_c_stale"]);
        assert.equal(fixture.batchBodies.length, 0);
        assert.equal(fixture.updateBodies.length, 1);
        const launched = fixture.runBodies[0] as { caseIds: string[] };
        assert.deepEqual(launched.caseIds, ["row_c_refund"]);
      });
    } finally {
      await fixture.close();
    }
  });

  test("a disabled case keeps its hosted history and simply does not run", async () => {
    // `disabled: true` means "the loader skips this case (it stays in the
    // file)". Deleting the hosted row would destroy the case's iterations the
    // moment somebody parks a flaky test, and re-enabling it tomorrow would
    // not bring them back. Declared-but-disabled is kept; only cases the file
    // no longer declares AT ALL are stale.
    const fixture = await startFileRunFixture({
      existingCases: [
        { id: "row_c_refund", declaredId: "c_refund", title: "Refunds" },
        { id: "row_c_parked", declaredId: "c_parked", title: "Parked" },
      ],
    });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(
          file,
          `${VALID_SUITE_FILE}  - id: c_parked\n    title: Parked\n    disabled: true\n    steps:\n      - id: step-1\n        kind: prompt\n        prompt: Parked for now.\n`,
          "utf8"
        );
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        // Kept — not deleted. The parked row is updated so the hosted
        // definition matches the file; it is still left out of the launch.
        assert.deepEqual(fixture.deletedCaseIds, []);
        assert.equal(fixture.updateBodies.length, 2);
        const parkedUpdate = fixture.updateBodies.find(
          (body) => (body as { title?: string }).title === "Parked"
        ) as { title: string; steps: Array<{ prompt: string }> };
        assert.equal(parkedUpdate.steps[0]?.prompt, "Parked for now.");
        const launched = fixture.runBodies[0] as { caseIds: string[] };
        assert.deepEqual(launched.caseIds, ["row_c_refund"]);
      });
    } finally {
      await fixture.close();
    }
  });

  test("a newly declared disabled case is created but not launched", async () => {
    const fixture = await startFileRunFixture({
      existingCases: [
        { id: "row_c_refund", declaredId: "c_refund", title: "Refunds" },
      ],
    });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(
          file,
          `${VALID_SUITE_FILE}  - id: c_parked\n    title: Parked\n    disabled: true\n    steps:\n      - id: step-1\n        kind: prompt\n        prompt: Parked for now.\n`,
          "utf8"
        );
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        assert.equal(fixture.batchBodies.length, 1);
        const created = (
          fixture.batchBodies[0] as { cases: Array<{ id: string }> }
        ).cases;
        assert.deepEqual(
          created.map((entry) => entry.id),
          ["c_parked"]
        );
        const launched = fixture.runBodies[0] as { caseIds: string[] };
        assert.deepEqual(launched.caseIds, ["row_c_refund"]);
      });
    } finally {
      await fixture.close();
    }
  });

  test("updating a file-owned case clears removed negative and check fields", async () => {
    const fixture = await startFileRunFixture({
      existingCases: [
        {
          id: "row_c_refund",
          declaredId: "c_refund",
          title: "Refunds a duplicate charge",
        },
      ],
    });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            {
              telemetry: telemetryDisabled,
            }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        assert.equal(fixture.updateBodies.length, 1);
        const body = fixture.updateBodies[0] as Record<string, unknown>;
        assert.equal(body.isNegative, false);
        assert.equal(body.checks, null);
        assert.equal(body.expectedOutput, "");
      });
    } finally {
      await fixture.close();
    }
  });

  test("the same file with different --iterations is not treated as a retry", async () => {
    const fixture = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const first = await captureProcessOutput(() =>
          main(
            runFileArgv(
              fixture.baseUrl,
              "--file",
              file,
              "--project",
              "Alpha",
              "--iterations",
              "1"
            ),
            { telemetry: telemetryDisabled }
          )
        );
        const second = await captureProcessOutput(() =>
          main(
            runFileArgv(
              fixture.baseUrl,
              "--file",
              file,
              "--project",
              "Alpha",
              "--iterations",
              "10"
            ),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(first.result.exitCode, 0, first.stderr);
        assert.equal(second.result.exitCode, 0, second.stderr);
        const keys = fixture.runBodies.map(
          (body) => (body as { idempotencyKey: string }).idempotencyKey
        );
        assert.equal(keys.length, 2);
        assert.notEqual(keys[0], keys[1]);
        const ids = [first, second].map(
          (entry) => JSON.parse(entry.stdout).runId
        );
        assert.deepEqual(ids, ["run-file-1", "run-file-2"]);
      });
    } finally {
      await fixture.close();
    }
  });

  test("a file with every case disabled is refused rather than run unscoped", async () => {
    const fixture = await startFileRunFixture({
      existingCases: [
        { id: "row_c_refund", declaredId: "c_refund", title: "Refunds" },
      ],
    });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(
          file,
          VALID_SUITE_FILE.replace(
            "    title: Refunds a duplicate charge",
            "    disabled: true\n    title: Refunds a duplicate charge"
          ),
          "utf8"
        );
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            {
              telemetry: telemetryDisabled,
            }
          )
        );
        assert.equal(run.result.exitCode, 2, run.stderr);
        assert.match(run.stderr, /NO_ENABLED_CASES/);
        assert.equal(fixture.runBodies.length, 0);
      });
    } finally {
      await fixture.close();
    }
  });

  test("--case cannot launch a disabled case the file still declares", async () => {
    const fixture = await startFileRunFixture({
      existingCases: [
        { id: "row_c_refund", declaredId: "c_refund", title: "Refunds" },
        { id: "row_c_parked", declaredId: "c_parked", title: "Parked" },
      ],
    });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(
          file,
          `${VALID_SUITE_FILE}  - id: c_parked\n    title: Parked\n    disabled: true\n    steps:\n      - id: step-1\n        kind: prompt\n        prompt: Parked for now.\n`,
          "utf8"
        );
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(
              fixture.baseUrl,
              "--file",
              file,
              "--project",
              "Alpha",
              "--case",
              "c_parked"
            ),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(run.result.exitCode, 2, run.stderr);
        assert.match(run.stderr, /CASE_DISABLED/);
        assert.equal(fixture.runBodies.length, 0);
      });
    } finally {
      await fixture.close();
    }
  });

  test("defaults.repetitions is uploaded as the v2 suite policy", async () => {
    const fixture = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(
          file,
          VALID_SUITE_FILE.replace(
            "    title: Refunds a duplicate charge",
            "    repetitions: 1\n    title: Refunds a duplicate charge"
          ),
          "utf8"
        );
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(fixture.baseUrl, "--file", file, "--project", "Alpha"),
            {
              telemetry: telemetryDisabled,
            }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        const synced = fixture.fromFileBodies[0] as Record<string, unknown>;
        assert.equal("minIterations" in synced, false);
        assert.equal(synced.verdictPolicyVersion, 2);
        // The DECLARED shape the route accepts, not the loader's resolved one.
        // `minEligibleTrials` is absent because the file omitted it, and
        // omission is what selects the `allConfiguredTrialsAttempted` rule on
        // both sides — the receiver re-resolves it identically, so dropping the
        // key preserves the policy instead of approximating it.
        assert.deepEqual(synced.verdictPolicyDefaults, {
          repetitions: 5,
          passThreshold: 0.8,
          validity: {
            minCompletionRate: 0.8,
            maxEvaluatorErrorRate: 0.1,
          },
        });
        const batch = fixture.batchBodies[0] as {
          cases: Array<{
            iterations: number;
            repetitions: number;
            passThreshold: number;
          }>;
        };
        assert.equal(batch.cases[0].iterations, 1);
        assert.equal(batch.cases[0].repetitions, 1);
        assert.equal(batch.cases[0].passThreshold, 0.8);
      });
    } finally {
      await fixture.close();
    }
  });

  test("speaks vocabulary 2 when the deployment advertises it, and 1 when it does not", async () => {
    // Advertised: the header rides EVERY request after the handshake, and the
    // batch body uses the canonical keys.
    const advertising = await startFileRunFixture({ vocabulary: 2 });
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(
              advertising.baseUrl,
              "--file",
              file,
              "--project",
              "Alpha"
            ),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        const batch = advertising.batchBodies[0] as {
          cases: Array<Record<string, unknown>>;
        };
        assert.equal(batch.cases[0].iterations, 5);
        assert.equal(batch.cases[0].legacyIterations, 5);
        assert.equal("repetitions" in batch.cases[0], false);
        assert.equal("checks" in batch.cases[0], false);
        // The handshake itself is made without the header — the CLI has not
        // learned the answer yet — and every write after it carries "2".
        const byPath = (suffix: string) =>
          advertising.vocabularyHeaders.filter((h) => h.path.endsWith(suffix));
        assert.deepEqual(
          byPath("/capabilities").map((h) => h.value),
          [undefined]
        );
        assert.deepEqual(
          byPath("/from-file").map((h) => h.value),
          ["2"]
        );
        assert.deepEqual(
          byPath("/cases/batch").map((h) => h.value),
          ["2"]
        );
        assert.deepEqual(
          byPath("/eval-runs").map((h) => h.value),
          ["2"]
        );
      });
    } finally {
      await advertising.close();
    }

    // Not advertised: no header anywhere, and the vocabulary-1 body.
    const silent = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const file = path.join(dir, "suite.yaml");
        await writeFile(file, VALID_SUITE_FILE, "utf8");
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(silent.baseUrl, "--file", file, "--project", "Alpha"),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        const batch = silent.batchBodies[0] as {
          cases: Array<Record<string, unknown>>;
        };
        assert.equal(batch.cases[0].iterations, 5);
        assert.equal(batch.cases[0].repetitions, 5);
        assert.equal("legacyIterations" in batch.cases[0], false);
        assert.ok(silent.vocabularyHeaders.length > 0);
        assert.ok(silent.vocabularyHeaders.every((h) => h.value === undefined));
      });
    } finally {
      await silent.close();
    }
  });

  test("authored toolPolicy is refused while validity gates are uploaded", async () => {
    const fixture = await startFileRunFixture();
    try {
      await withTempDir(async (dir) => {
        const policyFile = path.join(dir, "policy.yaml");
        await writeFile(
          policyFile,
          VALID_SUITE_FILE.replace(
            "  validity: {}",
            "  toolPolicy:\n    mode: readOnly\n  validity: {}"
          ),
          "utf8"
        );
        const policy = await captureProcessOutput(() =>
          main(
            runFileArgv(
              fixture.baseUrl,
              "--file",
              policyFile,
              "--project",
              "Alpha"
            ),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(policy.result.exitCode, 2, policy.stderr);
        assert.match(policy.stderr, /TOOL_POLICY_UNSUPPORTED/);
        // The remediation names the command that CAN enforce the policy.
        assert.match(policy.stderr, /mcpjam test <file>/);

        const validityFile = path.join(dir, "validity.yaml");
        await writeFile(
          validityFile,
          VALID_SUITE_FILE.replace(
            "  validity: {}",
            "  validity:\n    minEligibleTrials: 3"
          ),
          "utf8"
        );
        const validity = await captureProcessOutput(() =>
          main(
            runFileArgv(
              fixture.baseUrl,
              "--file",
              validityFile,
              "--project",
              "Alpha"
            ),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(validity.result.exitCode, 0, validity.stderr);
        const synced = fixture.fromFileBodies.at(-1) as Record<string, any>;
        // An explicit `minEligibleTrials` carries back out as the number the
        // file wrote, rather than as the `coverage` union it resolves to.
        assert.deepEqual(synced.verdictPolicyDefaults.validity, {
          minEligibleTrials: 3,
          minCompletionRate: 0.8,
          maxEvaluatorErrorRate: 0.1,
        });
        assert.equal(fixture.runBodies.length, 1);
      });
    } finally {
      await fixture.close();
    }
  });

  test("an exported environment-only file runs with zero legacy servers", async () => {
    await withTempDir(async () => {
      const exported = await runExport(
        {
          detail: {
            environment: { servers: [], computerEnvironment: null },
            environmentIds: ["env-a"],
          },
        },
        "--suite",
        "Billing smoke"
      );
      assert.equal(exported.exitCode, 0, exported.stderr);
      const fixture = await startFileRunFixture({
        environmentName: "Production",
      });
      try {
        const run = await captureProcessOutput(() =>
          main(
            runFileArgv(
              fixture.baseUrl,
              "--file",
              JSON.parse(exported.stdout).path,
              "--project",
              "Alpha"
            ),
            { telemetry: telemetryDisabled }
          )
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        assert.equal(fixture.suitePatches.length, 1);
        assert.deepEqual(
          (fixture.suitePatches[0] as { environmentIds: string[] })
            .environmentIds,
          ["env-prod"]
        );
        assert.deepEqual(
          (
            fixture.fromFileBodies[0] as {
              environment: { servers: string[] };
            }
          ).environment.servers,
          []
        );
        const launched = fixture.runBodies[0] as { environmentId?: string };
        assert.equal(launched.environmentId, "env-prod");
      } finally {
        await fixture.close();
      }
    });
  });
});

describe("file-owned case bodies and idempotency", () => {
  test("an update body clears isNegative and checks when the file dropped them", () => {
    const loaded = loadEvalSuiteFile(VALID_SUITE_FILE);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    const testCase = loaded.resolved.enabledCases[0];
    assert.deepEqual(
      fileCaseToUpdateBody({
        ...testCase,
        suppressedSuiteStandardCheckIds: ["response.errors"],
      }).suppressedSuiteStandardCheckIds,
      ["response.errors"]
    );
    assert.deepEqual(
      fileCaseToUpdateBody(testCase, ["response.errors"])
        .suppressedSuiteStandardCheckIds,
      []
    );
    const created = fileCaseToCreateBody(testCase);
    assert.equal("isNegative" in created, false);
    assert.equal("checks" in created, false);
    const updated = fileCaseToUpdateBody(testCase);
    assert.equal(updated.isNegative, false);
    assert.equal(updated.checks, null);
    assert.equal(updated.expectedOutput, "");
    assert.equal(updated.intent, null);
  });

  test("a case's replies to a server's question reach the create body, and an update clears only ones the hosted case had", () => {
    const replies = [
      { server: "billing", message: "Delete", action: "accept", content: { sure: true } },
      { action: "decline" },
    ];
    const withReplies = loadEvalSuiteFile(
      VALID_SUITE_FILE.replace(
        "        prompt: Refund the duplicate charge on invoice 4471.\n",
        "        prompt: Refund the duplicate charge on invoice 4471.\n" +
          "    inputAnswers:\n" +
          "      - server: billing\n        message: Delete\n        action: accept\n        content:\n          sure: true\n" +
          "      - action: decline\n"
      )
    );
    assert.equal(withReplies.ok, true);
    if (!withReplies.ok) return;
    const testCase = withReplies.resolved.enabledCases[0];
    assert.deepEqual(testCase.inputAnswers, replies);
    assert.deepEqual(fileCaseToCreateBody(testCase).inputAnswers, replies);
    assert.deepEqual(fileCaseToUpdateBody(testCase).inputAnswers, replies);

    const plain = loadEvalSuiteFile(VALID_SUITE_FILE);
    assert.equal(plain.ok, true);
    if (!plain.ok) return;
    const dropped = plain.resolved.enabledCases[0];
    // Nothing is sent for a case that never had replies: an Inspector that
    // predates the field refuses an unknown key, which would fail every sync.
    assert.equal("inputAnswers" in fileCaseToCreateBody(dropped), false);
    assert.equal("inputAnswers" in fileCaseToUpdateBody(dropped), false);
    assert.equal(
      fileCaseToUpdateBody(dropped, undefined, 1, replies).inputAnswers,
      null
    );
  });

  test("a case's approval rules reach the create and update bodies, and an update clears ones the file dropped", () => {
    const rules = [
      { server: "billing", tool: "refund", action: "approve", times: 1 },
      { tool: "cancel_booking", action: "deny" },
    ];
    const withRules = loadEvalSuiteFile(
      VALID_SUITE_FILE.replace(
        "        prompt: Refund the duplicate charge on invoice 4471.\n",
        "        prompt: Refund the duplicate charge on invoice 4471.\n" +
          "    toolApprovals:\n" +
          "      - server: billing\n        tool: refund\n        action: approve\n        times: 1\n" +
          "      - tool: cancel_booking\n        action: deny\n"
      )
    );
    assert.equal(withRules.ok, true);
    if (!withRules.ok) return;
    const testCase = withRules.resolved.enabledCases[0];
    assert.deepEqual(testCase.toolApprovals, rules);
    assert.deepEqual(fileCaseToCreateBody(testCase).toolApprovals, rules);
    assert.deepEqual(fileCaseToUpdateBody(testCase).toolApprovals, rules);

    const plain = loadEvalSuiteFile(VALID_SUITE_FILE);
    assert.equal(plain.ok, true);
    if (!plain.ok) return;
    const dropped = plain.resolved.enabledCases[0];
    assert.equal("toolApprovals" in fileCaseToCreateBody(dropped), false);
    assert.equal("toolApprovals" in fileCaseToUpdateBody(dropped), false);
    // A hosted case that kept a deny rule loses it with the file's.
    assert.equal(
      fileCaseToUpdateBody(dropped, undefined, 1, undefined, rules).toolApprovals,
      null
    );
  });

  test("under vocabulary 2 the bodies spell the count and the rules canonically", () => {
    // The vocabulary-2 half of the pin `eval-case-vocabulary-2-cli-body.test.ts`
    // holds on the server: these keys, and only these keys, are what the
    // route accepts under `x-mcpjam-eval-vocabulary: 2`. The old body
    // (`iterations` + `repetitions` + `checks`) is a 400 there.
    const loaded = loadEvalSuiteFile(VALID_SUITE_FILE);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    const testCase = loaded.resolved.enabledCases[0];
    const rule = { type: "toolCalledAtLeastOnce", toolName: "search" } as const;

    const created = fileCaseToCreateBody(
      { ...testCase, assertions: [rule] },
      2
    );
    assert.equal(created.iterations, testCase.iterations);
    assert.equal(created.legacyIterations, testCase.iterations);
    assert.deepEqual(created.assertions, { mode: "replace", list: [rule] });
    assert.equal("repetitions" in created, false);
    assert.equal("checks" in created, false);
    // No rules → no override key on create, exactly as under vocabulary 1.
    assert.equal("assertions" in fileCaseToCreateBody(testCase, 2), false);

    const updated = fileCaseToUpdateBody(testCase, undefined, 2);
    assert.equal(updated.iterations, testCase.iterations);
    assert.equal(updated.legacyIterations, testCase.iterations);
    assert.equal(updated.assertions, null);
    assert.equal("repetitions" in updated, false);
    assert.equal("checks" in updated, false);

    // And vocabulary 1 is still the default: the same call with no
    // vocabulary is byte-for-byte the body every earlier release sent.
    assert.deepEqual(
      fileCaseToCreateBody(testCase),
      fileCaseToCreateBody(testCase, 1)
    );
    assert.deepEqual(
      Object.keys(fileCaseToUpdateBody(testCase)),
      Object.keys(fileCaseToUpdateBody(testCase, undefined, 1))
    );
  });

  test("case bodies carry the converter's claim, and clear it on re-sync", () => {
    const imported = loadEvalSuiteFile(IMPORTED_SUITE_FILE);
    assert.equal(imported.ok, true);
    if (!imported.ok) return;
    const claimed = imported.resolved.cases.find((c) => c.id === "c_refund")!;
    assert.deepEqual(fileCaseToCreateBody(claimed).import, {
      status: "exact",
      sourceCaseKey: "upstream/refunds/duplicate-charge",
      note: "1:1 with the upstream single-turn assertion form.",
    });
    assert.deepEqual(fileCaseToUpdateBody(claimed).import, {
      status: "exact",
      sourceCaseKey: "upstream/refunds/duplicate-charge",
      note: "1:1 with the upstream single-turn assertion form.",
    });

    // A native case never acquires provenance it was not authored with.
    const native = loadEvalSuiteFile(VALID_SUITE_FILE);
    assert.equal(native.ok, true);
    if (!native.ok) return;
    const plain = native.resolved.cases[0];
    assert.equal("import" in fileCaseToCreateBody(plain), false);
    // …but the PATCH body states `null`, because omission on PATCH means
    // "leave the stored value" — so a file whose author deleted the import
    // block would otherwise re-sync onto a row still carrying the old claim.
    assert.equal(fileCaseToUpdateBody(plain).import, null);
  });

  test("case bodies preserve an authored intent and clear a removed one", () => {
    const loaded = loadEvalSuiteFile(VALID_SUITE_FILE);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    const labelled = { ...loaded.resolved.cases[0], intent: "refund" };
    assert.equal(fileCaseToCreateBody(labelled).intent, "refund");
    assert.equal(fileCaseToUpdateBody(labelled).intent, "refund");
    assert.equal(fileCaseToUpdateBody(loaded.resolved.cases[0]).intent, null);
  });

  test("case bodies preserve and clear authored scenarios", () => {
    const loaded = loadEvalSuiteFile(VALID_SUITE_FILE);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    const contextual = { ...loaded.resolved.cases[0], scenario: "checkout" };
    assert.equal(fileCaseToCreateBody(contextual).scenario, "checkout");
    assert.equal(fileCaseToUpdateBody(contextual).scenario, "checkout");
    assert.equal(fileCaseToUpdateBody(loaded.resolved.cases[0]).scenario, null);
  });

  test("case bodies preserve an authored kind and clear a removed one", () => {
    const loaded = loadEvalSuiteFile(VALID_SUITE_FILE);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    const labelled = {
      ...loaded.resolved.cases[0],
      kind: "regression" as const,
    };
    assert.equal(fileCaseToCreateBody(labelled).kind, "regression");
    assert.equal(fileCaseToUpdateBody(labelled).kind, "regression");
    assert.equal(fileCaseToUpdateBody(loaded.resolved.cases[0]).kind, null);
  });

  test("file runs mint a fresh retry key unless the caller supplies one", () => {
    const one = resolveFileRunIdempotencyKey();
    const another = resolveFileRunIdempotencyKey();
    assert.notEqual(one, another);
    assert.match(one, /^[0-9a-f-]{36}$/i);
    assert.equal(resolveFileRunIdempotencyKey("caller-retry-key"), "caller-retry-key");
  });
});
