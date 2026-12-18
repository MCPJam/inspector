import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { EvalReportingError, type LocalEvalRunReporter } from "@mcpjam/sdk";
import { MockLanguageModelV3 } from "ai/test";
import { main } from "../src/index.js";
import { shouldPromptForLocalUpload } from "../src/lib/local-test-upload.js";
import { captureProcessOutput, telemetryDisabled } from "./support/cli-run.js";
import { evalIdentityFixture } from "./support/eval-identity.mjs";

const FIXTURE = fileURLToPath(
  new URL("./fixtures/policy-target-server.mjs", import.meta.url)
);
const PROVIDER_KEY = "sk-ant-api03-CLISENTINELCLISENTINELCLISENTINEL";

let callCounter = 0;
function scriptedReadModel() {
  return new MockLanguageModelV3({
    doGenerate: async (options) => {
      const prompt = options.prompt as unknown as Array<{ role: string }>;
      const afterTool = prompt.some((m) => m.role === "tool");
      const usage = {
        inputTokens: {
          total: 1,
          noCache: 1,
          cacheRead: undefined,
          cacheWrite: undefined,
        },
        outputTokens: { total: 1, text: 1, reasoning: undefined },
      };
      if (afterTool) {
        return {
          content: [{ type: "text" as const, text: "Done." }],
          finishReason: { unified: "stop" as const, raw: undefined },
          usage,
          warnings: [],
        };
      }
      return {
        content: [
          {
            type: "tool-call" as const,
            toolCallId: `call_${++callCounter}`,
            toolName: "read_note",
            input: JSON.stringify({ id: "1" }),
          },
        ],
        finishReason: { unified: "tool-calls" as const, raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
}

function writeTestWorkspace(suiteId = "notes-smoke"): {
  cwd: string;
  suitePath: string;
} {
  const cwd = mkdtempSync(path.join(tmpdir(), "mcpjam-local-upload-"));
  writeFileSync(
    path.join(cwd, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        notes: {
          command: process.execPath,
          args: [FIXTURE],
        },
      },
    })
  );
  const suitePath = path.join(cwd, "suite.yaml");
  writeFileSync(
    suitePath,
    `schemaVersion: "2"
mode: agentWorkflow
reportingMode: standard
suite:
  id: ${suiteId}
  name: Notes Smoke
target:
  servers:
    - name: notes
defaults:
  model: anthropic/claude-haiku-4.5
  iterations: 1
  passThreshold: 0.5
  validity:
    minCompletionRate: 0.8
    maxEvaluatorErrorRate: 0.1
  judge:
    enabled: false
cases:
  - id: c_read
    title: reads the note
    steps:
      - id: s1
        kind: prompt
        prompt: Read note 1
      - id: a1
        kind: assert
        assertion:
          type: toolCalledAtLeastOnce
          toolName: read_note
`
  );
  return { cwd, suitePath };
}

test("default run does not upload and does not prompt when not a TTY", async () => {
  const identity = await evalIdentityFixture();
  try {
    const { cwd, suitePath } = writeTestWorkspace();
    let uploadCalls = 0;
    let promptCalls = 0;
    const uploadReporter: LocalEvalRunReporter = async () => {
      uploadCalls++;
      throw new Error("should not upload");
    };

    const out = await captureProcessOutput(() =>
      main(["node", "mcpjam", "--format", "human", "test", suitePath], {
        telemetry: telemetryDisabled,
        localTest: {
          cwd,
          env: {
            ANTHROPIC_API_KEY: PROVIDER_KEY,
            ...identity.env,
          },
          isTTY: false,
          promptUpload: async () => {
            promptCalls++;
            return "y";
          },
          uploadReporter,
          runtime: {
            createLanguageModel: () => scriptedReadModel() as never,
          },
        },
      })
    );

    assert.equal(process.exitCode, 0, out.stderr);
    assert.equal(uploadCalls, 0);
    assert.equal(promptCalls, 0);
    assert.match(out.stdout, /Upload: off/);
  } finally {
    await identity.close();
  }
});

test("--upload binds strictly to suite.id and prints run ID, link, and eval trace command", async () => {
  const identity = await evalIdentityFixture();
  try {
    const { cwd, suitePath } = writeTestWorkspace("notes-smoke");
    const seenInputs: Array<Parameters<LocalEvalRunReporter>[0]> = [];
    const uploadReporter: LocalEvalRunReporter = async (input) => {
      seenInputs.push(input);
      return {
        suiteId: "suite_db_1",
        runId: "run_db_99",
        projectId: "project_fixture",
        url: "https://app.mcpjam.com/evals/suite_db_1/runs/run_db_99?project=project_fixture",
        status: "completed",
        result: "passed",
        summary: { total: 1, passed: 1, failed: 0, passRate: 100 },
      };
    };

    const out = await captureProcessOutput(() =>
      main(["node", "mcpjam", "--format", "human", "test", suitePath, "--upload"], {
        telemetry: telemetryDisabled,
        localTest: {
          cwd,
          env: {
            ANTHROPIC_API_KEY: PROVIDER_KEY,
            ...identity.env,
          },
          isTTY: false,
          uploadReporter,
          runtime: {
            createLanguageModel: () => scriptedReadModel() as never,
          },
        },
      })
    );

    assert.equal(process.exitCode, 0, out.stderr);
    assert.equal(seenInputs.length, 1);
    assert.equal(seenInputs[0]!.declaredSuiteId, "notes-smoke");
    assert.equal(seenInputs[0]!.suiteName, undefined);
    assert.match(out.stdout, /run_db_99/);
    assert.match(
      out.stdout,
      /https:\/\/app\.mcpjam\.com\/evals\/suite_db_1\/runs\/run_db_99\?project=project_fixture/
    );
    assert.match(
      out.stdout,
      /mcpjam cloud eval trace --run run_db_99 --iteration <iteration-id> --project project_fixture/
    );
  } finally {
    await identity.close();
  }
});

test("TTY prompt names project + conversation/tool results, and Enter means no upload", async () => {
  const identity = await evalIdentityFixture();
  try {
    const { cwd, suitePath } = writeTestWorkspace();
    let uploadCalls = 0;
    const questions: string[] = [];

    const out = await captureProcessOutput(() =>
      main(["node", "mcpjam", "--format", "human", "test", suitePath], {
        telemetry: telemetryDisabled,
        localTest: {
          cwd,
          env: {
            ANTHROPIC_API_KEY: PROVIDER_KEY,
            ...identity.env,
          },
          isTTY: true,
          promptUpload: async (question) => {
            questions.push(question);
            return "";
          },
          uploadReporter: async () => {
            uploadCalls++;
            throw new Error("Enter must not upload");
          },
          runtime: {
            createLanguageModel: () => scriptedReadModel() as never,
          },
        },
      })
    );

    assert.equal(process.exitCode, 0, out.stderr);
    assert.equal(questions.length, 1);
    assert.match(questions[0]!, /to project Default\?/);
    assert.match(questions[0]!, /conversation and tool results/i);
    assert.match(questions[0]!, /\[y\/N\]/);
    assert.equal(uploadCalls, 0);
  } finally {
    await identity.close();
  }
});

test("TTY prompt uploads when user answers y and prints run ID, link, and eval trace command", async () => {
  const identity = await evalIdentityFixture();
  try {
    const { cwd, suitePath } = writeTestWorkspace();
    let uploadCalls = 0;

    const out = await captureProcessOutput(() =>
      main(["node", "mcpjam", "--format", "human", "test", suitePath], {
        telemetry: telemetryDisabled,
        localTest: {
          cwd,
          env: {
            ANTHROPIC_API_KEY: PROVIDER_KEY,
            ...identity.env,
          },
          isTTY: true,
          promptUpload: async () => "y",
          uploadReporter: async (input) => {
            uploadCalls++;
            assert.equal(input.declaredSuiteId, "notes-smoke");
            assert.equal(input.suiteName, undefined);
            return {
              suiteId: "suite_db_2",
              runId: "run_db_tty",
              projectId: "project_fixture",
              url: "https://app.mcpjam.com/evals/suite_db_2/runs/run_db_tty?project=project_fixture",
              status: "completed",
              result: "passed",
              summary: { total: 1, passed: 1, failed: 0, passRate: 100 },
            };
          },
          runtime: {
            createLanguageModel: () => scriptedReadModel() as never,
          },
        },
      })
    );

    assert.equal(process.exitCode, 0, out.stderr);
    assert.equal(uploadCalls, 1);
    assert.match(out.stderr, /Uploaded run: run_db_tty/);
    assert.match(
      out.stderr,
      /Link: https:\/\/app\.mcpjam\.com\/evals\/suite_db_2\/runs\/run_db_tty\?project=project_fixture/
    );
    assert.match(
      out.stderr,
      /Inspect trace: mcpjam cloud eval trace --run run_db_tty --iteration <iteration-id> --project project_fixture/
    );
  } finally {
    await identity.close();
  }
});

test("TTY prompt is suppressed in CI, --quiet, --reporter, and --format json", async () => {
  const identity = await evalIdentityFixture();
  try {
    const { cwd, suitePath } = writeTestWorkspace();

    const cases: Array<{
      label: string;
      args: string[];
      extraEnv?: Record<string, string>;
    }> = [
      { label: "CI=true", args: ["--format", "human", "test", suitePath], extraEnv: { CI: "true" } },
      { label: "--quiet", args: ["--format", "human", "--quiet", "test", suitePath] },
      { label: "--reporter", args: ["--format", "human", "test", suitePath, "--reporter", "json-summary"] },
      { label: "--format json", args: ["--format", "json", "test", suitePath] },
      { label: "--no-upload", args: ["--format", "human", "test", suitePath, "--no-upload"] },
    ];

    for (const scenario of cases) {
      let prompted = false;
      const out = await captureProcessOutput(() =>
        main(["node", "mcpjam", ...scenario.args], {
          telemetry: telemetryDisabled,
          localTest: {
            cwd,
            env: {
              ANTHROPIC_API_KEY: PROVIDER_KEY,
              ...identity.env,
              ...scenario.extraEnv,
            },
            isTTY: true,
            promptUpload: async () => {
              prompted = true;
              return "y";
            },
            runtime: {
              createLanguageModel: () => scriptedReadModel() as never,
            },
          },
        })
      );
      assert.equal(process.exitCode, 0, `${scenario.label}: ${out.stderr}`);
      assert.equal(prompted, false, `${scenario.label} must not prompt`);
    }
  } finally {
    await identity.close();
  }
});

test("unresolved suite.id keeps the run local with the registration command", async () => {
  const identity = await evalIdentityFixture();
  try {
    const { cwd, suitePath } = writeTestWorkspace("missing-suite");

    const out = await captureProcessOutput(() =>
      main(["node", "mcpjam", "--format", "human", "test", suitePath, "--upload"], {
        telemetry: telemetryDisabled,
        localTest: {
          cwd,
          env: {
            ANTHROPIC_API_KEY: PROVIDER_KEY,
            ...identity.env,
          },
          isTTY: false,
          uploadReporter: async () => {
            throw new EvalReportingError(
              'DECLARED_SUITE_NOT_FOUND: Suite "missing-suite" was not found in this project.',
              {
                statusCode: 404,
                endpoint:
                  "/api/v1/projects/project_fixture/eval-ingest/report",
              }
            );
          },
          runtime: {
            createLanguageModel: () => scriptedReadModel() as never,
          },
        },
      })
    );

    assert.equal(process.exitCode, 4, out.stderr);
    assert.match(out.stdout, /Upload: kept local/);
    assert.match(out.stdout, /missing-suite/);
    assert.match(out.stdout, /mcpjam cloud eval run --file .* --register-only/);
  } finally {
    await identity.close();
  }
});

test("unregistered case keeps the run local with the re-register command and exits 4", async () => {
  const identity = await evalIdentityFixture();
  try {
    const { cwd, suitePath } = writeTestWorkspace("notes-smoke");

    const out = await captureProcessOutput(() =>
      main(["node", "mcpjam", "--format", "human", "test", suitePath, "--upload"], {
        telemetry: telemetryDisabled,
        localTest: {
          cwd,
          env: {
            ANTHROPIC_API_KEY: PROVIDER_KEY,
            ...identity.env,
          },
          isTTY: false,
          uploadReporter: async () => {
            throw new EvalReportingError(
              'DECLARED_SUITE_CASE_NOT_FOUND: Case "c_new" is not registered in suite "notes-smoke". Re-register the suite file first.',
              {
                statusCode: 409,
                endpoint:
                  "/api/v1/projects/project_fixture/eval-ingest/report",
              }
            );
          },
          runtime: {
            createLanguageModel: () => scriptedReadModel() as never,
          },
        },
      })
    );

    assert.equal(process.exitCode, 4, out.stderr);
    assert.match(out.stdout, /Upload: kept local/);
    assert.match(out.stdout, /Re-register it first with/);
    assert.match(out.stdout, /mcpjam cloud eval run --file .* --register-only/);
  } finally {
    await identity.close();
  }
});

test("explicit --upload exits 4 on upload failure, while answering no at the TTY prompt stays 0", async () => {
  const identity = await evalIdentityFixture();
  try {
    const { cwd, suitePath } = writeTestWorkspace("notes-smoke");

    const failedUpload = await captureProcessOutput(() =>
      main(["node", "mcpjam", "--format", "human", "test", suitePath, "--upload"], {
        telemetry: telemetryDisabled,
        localTest: {
          cwd,
          env: {
            ANTHROPIC_API_KEY: PROVIDER_KEY,
            ...identity.env,
          },
          isTTY: false,
          uploadReporter: async () => {
            throw new Error("503 service unavailable");
          },
          runtime: {
            createLanguageModel: () => scriptedReadModel() as never,
          },
        },
      })
    );

    assert.equal(process.exitCode, 4, failedUpload.stderr);
    assert.match(failedUpload.stdout, /Upload: kept local/);

    let uploadCalls = 0;
    const declinedPrompt = await captureProcessOutput(() =>
      main(["node", "mcpjam", "--format", "human", "test", suitePath], {
        telemetry: telemetryDisabled,
        localTest: {
          cwd,
          env: {
            ANTHROPIC_API_KEY: PROVIDER_KEY,
            ...identity.env,
          },
          isTTY: true,
          promptUpload: async () => "no",
          uploadReporter: async () => {
            uploadCalls++;
            throw new Error("Declining prompt must not upload");
          },
          runtime: {
            createLanguageModel: () => scriptedReadModel() as never,
          },
        },
      })
    );

    assert.equal(process.exitCode, 0, declinedPrompt.stderr);
    assert.equal(uploadCalls, 0);
  } finally {
    await identity.close();
  }
});

test("HTML reporter output has no internal names or raw JSON dumps", async () => {
  const identity = await evalIdentityFixture();
  try {
    const { cwd, suitePath } = writeTestWorkspace("notes-smoke");

    const out = await captureProcessOutput(() =>
      main(["node", "mcpjam", "test", suitePath, "--reporter", "html"], {
        telemetry: telemetryDisabled,
        localTest: {
          cwd,
          env: {
            ANTHROPIC_API_KEY: PROVIDER_KEY,
            ...identity.env,
          },
          isTTY: false,
          runtime: {
            createLanguageModel: () => scriptedReadModel() as never,
          },
        },
      })
    );

    assert.equal(process.exitCode, 0, out.stderr);
    assert.match(out.stdout, /<title>Notes Smoke — Eval Report<\/title>/);
    assert.doesNotMatch(out.stdout, /eval-local-run/);
    assert.doesNotMatch(out.stdout, /local-policy-v2/);
    assert.doesNotMatch(out.stdout, /eval-case/);
    assert.doesNotMatch(out.stdout, /platform:toolExecution/);
    assert.doesNotMatch(out.stdout, /"billingPaymentId"/);
    assert.match(out.stdout, /<dl class="tool-args"><dt>id<\/dt><dd>1<\/dd><\/dl>/);
  } finally {
    await identity.close();
  }
});

test("missing suite.id with --upload gives validation guidance including registration command", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "mcpjam-missing-id-"));
  const suitePath = path.join(cwd, "no-id.yaml");
  writeFileSync(
    suitePath,
    `schemaVersion: "2"
mode: agentWorkflow
reportingMode: standard
suite:
  name: Missing ID Suite
target:
  servers:
    - name: notes
defaults:
  model: anthropic/claude-haiku-4.5
cases:
  - id: c1
    title: Reads note
    steps:
      - id: s1
        kind: prompt
        prompt: Read note 1.
`
  );

  try {
    const out = await captureProcessOutput(() =>
      main(["node", "mcpjam", "test", suitePath, "--upload", "--project", "proj_1"], {
        telemetry: telemetryDisabled,
        localTest: {
          cwd,
          env: { ANTHROPIC_API_KEY: PROVIDER_KEY },
          isTTY: false,
        },
      })
    );

    assert.equal(process.exitCode, 2);
    assert.match(out.stderr, /Add suite\.id to the suite file/);
    assert.match(
      out.stderr,
      /mcpjam cloud eval run --file .*no-id\.yaml --project proj_1 --register-only/
    );
  } finally {
    process.exitCode = 0;
  }
});

test("missing suite.id without --upload on a TTY prints nothing about uploading", async () => {
  assert.equal(
    shouldPromptForLocalUpload({
      isTTY: true,
      env: {},
      quiet: false,
      format: "text",
      hasUploader: true,
      projectId: "proj_1",
      suiteId: undefined,
    }),
    false
  );

  const cwd = mkdtempSync(path.join(tmpdir(), "mcpjam-missing-id-tty-"));
  const suitePath = path.join(cwd, "no-id.yaml");
  writeFileSync(
    suitePath,
    `schemaVersion: "2"
mode: agentWorkflow
reportingMode: standard
suite:
  name: Missing ID Suite
target:
  servers:
    - name: notes
defaults:
  model: anthropic/claude-haiku-4.5
cases:
  - id: c1
    title: Reads note
    steps:
      - id: s1
        kind: prompt
        prompt: Read note 1.
`
  );

  try {
    const out = await captureProcessOutput(() =>
      main(["node", "mcpjam", "test", suitePath, "--project", "proj_1"], {
        telemetry: telemetryDisabled,
        localTest: {
          cwd,
          env: { ANTHROPIC_API_KEY: PROVIDER_KEY },
          isTTY: true,
        },
      })
    );

    assert.equal(process.exitCode, 2);
    assert.doesNotMatch(out.stderr, /Kept local:/);
    assert.doesNotMatch(out.stderr, /before uploading/);
    assert.doesNotMatch(out.stderr, /mcpjam cloud eval run/);
  } finally {
    process.exitCode = 0;
  }
});

test("redirecting stderr suppresses the TTY upload prompt even when stdin and stdout are TTYs", async () => {
  const { cwd, suitePath } = writeTestWorkspace();
  const identity = await evalIdentityFixture();
  let prompted = false;
  let uploadCalls = 0;
  const uploadReporter: LocalEvalRunReporter = async () => {
    uploadCalls += 1;
    throw new Error("should not upload when stderr is not a TTY");
  };

  const stdinDesc = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  const stdoutDesc = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  const stderrDesc = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");

  try {
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      configurable: true,
    });
    Object.defineProperty(process.stdout, "isTTY", {
      value: true,
      configurable: true,
    });
    Object.defineProperty(process.stderr, "isTTY", {
      value: false,
      configurable: true,
    });

    const out = await captureProcessOutput(() =>
      main(["node", "mcpjam", "test", suitePath], {
        telemetry: telemetryDisabled,
        localTest: {
          cwd,
          env: { ANTHROPIC_API_KEY: PROVIDER_KEY, ...identity.env },
          promptUpload: async () => {
            prompted = true;
            return "y";
          },
          uploadReporter,
          runtime: {
            createLanguageModel: () => scriptedReadModel() as never,
          },
        },
      })
    );

    assert.equal(process.exitCode, 0, out.stderr);
    assert.equal(prompted, false);
    assert.equal(uploadCalls, 0);
  } finally {
    if (stdinDesc) Object.defineProperty(process.stdin, "isTTY", stdinDesc);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
    if (stdoutDesc) Object.defineProperty(process.stdout, "isTTY", stdoutDesc);
    else delete (process.stdout as { isTTY?: boolean }).isTTY;
    if (stderrDesc) Object.defineProperty(process.stderr, "isTTY", stderrDesc);
    else delete (process.stderr as { isTTY?: boolean }).isTTY;
    process.exitCode = 0;
    await identity.close();
  }
});

test("mcpjam test --upload sends destination, bearer auth, verdictPolicy, and redacted body through the real reporter", async () => {
  const { cwd, suitePath } = writeTestWorkspace();
  const capturedRequests: Array<{
    url: string;
    authorization: string | undefined;
    rawBody: string;
    body: Record<string, unknown>;
  }> = [];

  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.headers.authorization !== "Bearer sk_real_reporter") {
      res
        .writeHead(401)
        .end(JSON.stringify({ code: "UNAUTHORIZED", message: "Bad token" }));
      return;
    }
    if (req.url === "/api/v1/projects") {
      res.end(
        JSON.stringify({
          items: [
            {
              id: "proj_real",
              name: "Real Project",
              organizationId: "org_real",
              updatedAt: 1,
            },
          ],
          nextCursor: null,
        })
      );
      return;
    }
    let rawBody = "";
    for await (const chunk of req) rawBody += chunk;
    const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
    if (req.url === "/api/v1/projects/proj_real/eval-ingest/start-run") {
      res.end(
        JSON.stringify({
          ok: true,
          runStartId: body.runStartId,
          organizationId: "org_real",
          projectId: "proj_real",
        })
      );
      return;
    }
    if (req.url === "/api/v1/projects/proj_real/eval-ingest/pay-iteration") {
      res.end(
        JSON.stringify({
          ok: true,
          ...body,
          paymentId: body.iterationKey,
        })
      );
      return;
    }
    if (req.url === "/api/v1/projects/proj_real/eval-ingest/report") {
      capturedRequests.push({
        url: req.url,
        authorization: req.headers.authorization,
        rawBody,
        body,
      });
      res.end(
        JSON.stringify({
          ok: true,
          suiteId: "suite_real_1",
          runId: "run_real_1",
          projectId: "proj_real",
          status: "completed",
          result: "passed",
          summary: { total: 1, passed: 1, failed: 0, passRate: 1 },
        })
      );
      return;
    }
    res.writeHead(404).end(JSON.stringify({ code: "NOT_FOUND" }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Missing server address");
  }

  const leakingModel = new MockLanguageModelV3({
    doGenerate: async (options) => {
      const prompt = options.prompt as unknown as Array<{ role: string }>;
      const afterTool = prompt.some((m) => m.role === "tool");
      const usage = {
        inputTokens: {
          total: 1,
          noCache: 1,
          cacheRead: undefined,
          cacheWrite: undefined,
        },
        outputTokens: { total: 1, text: 1, reasoning: undefined },
      };
      if (afterTool) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Done. Echoed key: ${PROVIDER_KEY}`,
            },
          ],
          finishReason: { unified: "stop" as const, raw: undefined },
          usage,
          warnings: [],
        };
      }
      return {
        content: [
          {
            type: "tool-call" as const,
            toolCallId: `call_${++callCounter}`,
            toolName: "read_note",
            input: JSON.stringify({ id: "1" }),
          },
        ],
        finishReason: { unified: "tool-calls" as const, raw: undefined },
        usage,
        warnings: [],
      };
    },
  });

  try {
    const out = await captureProcessOutput(() =>
      main(["node", "mcpjam", "--format", "human", "test", suitePath, "--upload"], {
        telemetry: telemetryDisabled,
        localTest: {
          cwd,
          env: {
            ANTHROPIC_API_KEY: PROVIDER_KEY,
            MCPJAM_API_KEY: "sk_real_reporter",
            MCPJAM_API_URL: `http://127.0.0.1:${address.port}/api/v1`,
          },
          isTTY: false,
          runtime: {
            createLanguageModel: () => leakingModel as never,
          },
        },
      })
    );

    assert.equal(process.exitCode, 0, out.stderr);
    assert.equal(capturedRequests.length, 1);
    const req = capturedRequests[0]!;
    assert.equal(req.url, "/api/v1/projects/proj_real/eval-ingest/report");
    assert.equal(req.authorization, "Bearer sk_real_reporter");
    assert.equal(req.body.declaredSuiteId, "notes-smoke");
    assert.equal(req.body.suiteName, undefined);
    assert.ok(req.body.verdictPolicy, "expected verdictPolicy in upload payload");
    assert.equal(
      req.rawBody.includes(PROVIDER_KEY),
      false,
      "provider secret must be redacted from uploaded payload"
    );
    assert.match(req.rawBody, /\[REDACTED\]/);
    assert.match(
      out.stdout,
      /mcpjam cloud eval iterations --run run_real_1 --project proj_real/
    );
    assert.match(
      out.stdout,
      /mcpjam cloud eval trace --run run_real_1 --iteration <iteration-id> --project proj_real/
    );
  } finally {
    process.exitCode = 0;
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  }
});
