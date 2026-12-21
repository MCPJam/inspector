/**
 * `mcpjam test <file>` through the real CLI `main()`: the real flag parser,
 * binding discovery, SDK runner, report renderers and exit mapping — against
 * a real stdio MCP server spawned from a temporary `.mcp.json`. Only the
 * language model is replaced, through the internal test seam; there is no
 * paid inference. Run identity is verified against a local platform fixture.
 */
import { evalIdentityFixture } from "./support/eval-identity.mjs";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  scriptedLanguageModel,
  type ScriptedGeneration,
} from "./support/scripted-language-model.js";
import { main } from "../src/index.js";
import { sha256HexOfBuffer } from "../src/lib/eval-run-file.js";
import { captureProcessOutput, telemetryDisabled } from "./support/cli-run.js";
import type { TelemetryOptions } from "../src/lib/telemetry.js";
import {
  cleanTelemetryEnv,
  createRecordingClient,
  createStatePath,
} from "./support/telemetry-harness.js";

const FIXTURE = fileURLToPath(
  new URL("./fixtures/policy-target-server.mjs", import.meta.url)
);
const PROVIDER_KEY = "sk-ant-api03-CLISENTINELCLISENTINELCLISENTINEL";

type Step =
  | { text: string }
  | { toolCalls: Array<{ toolName: string; input?: Record<string, unknown> }> }
  | { error: unknown };

type PromptMessage = {
  role: string;
  content: string | Array<{ type: string; text?: string }>;
};

let callCounter = 0;

function scripted(script: (userText: string, afterTool: boolean) => Step) {
  const generate = (options: { prompt: unknown }): ScriptedGeneration => {
    const prompt = options.prompt as unknown as PromptMessage[];
    let lastUser = -1;
    prompt.forEach((message, index) => {
      if (message.role === "user") lastUser = index;
    });
    const user = prompt[lastUser];
    const userText = !user
      ? ""
      : typeof user.content === "string"
      ? user.content
      : user.content.map((part) => part.text ?? "").join("");
    const afterTool = prompt
      .slice(lastUser + 1)
      .some((message) => message.role === "tool");
    const step = script(userText, afterTool);
    if ("error" in step) throw step.error;
    const usage = {
      inputTokens: {
        total: 1,
        noCache: 1,
        cacheRead: undefined,
        cacheWrite: undefined,
      },
      outputTokens: { total: 1, text: 1, reasoning: undefined },
    };
    if ("toolCalls" in step) {
      return {
        content: step.toolCalls.map((call) => ({
          type: "tool-call" as const,
          toolCallId: `call_${++callCounter}`,
          toolName: call.toolName,
          input: JSON.stringify(call.input ?? {}),
        })),
        finishReason: { unified: "tool-calls" as const, raw: undefined },
        usage,
        warnings: [],
      };
    }
    return {
      content: [{ type: "text" as const, text: step.text }],
      finishReason: { unified: "stop" as const, raw: undefined },
      usage,
      warnings: [],
    };
  };
  return scriptedLanguageModel(generate);
}

/** Call the tool the prompt's verb names, then answer. */
const byVerb = (userText: string, afterTool: boolean): Step => {
  if (afterTool) return { text: "Done." };
  if (/delete/i.test(userText))
    return { toolCalls: [{ toolName: "delete_note", input: { id: "1" } }] };
  if (/read/i.test(userText))
    return { toolCalls: [{ toolName: "read_note", input: { id: "1" } }] };
  return { text: "Nothing to do." };
};

const CASES = {
  read: `  - id: c_read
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
`,
  wantsEcho: `  - id: c_echo
    title: expects an echo it never gets
    steps:
      - id: s1
        kind: prompt
        prompt: Read note 1
      - id: a1
        kind: assert
        assertion:
          type: toolCalledAtLeastOnce
          toolName: echo
`,
  delete: `  - id: c_delete
    title: deletes the note
    steps:
      - id: s1
        kind: prompt
        prompt: Delete note 1
      - id: a1
        kind: assert
        assertion:
          type: toolCalledAtLeastOnce
          toolName: delete_note
`,
  direct: `  - id: c_direct
    title: calls a tool directly
    steps:
      - id: t1
        kind: toolCall
        serverName: notes
        toolName: read_note
        arguments: { id: "1" }
`,
};

function suite(
  cases: string,
  options: { servers?: string[]; toolPolicy?: string } = {}
): string {
  const servers = (options.servers ?? ["notes"])
    .map((name) => `    - name: ${name}`)
    .join("\n");
  return `schemaVersion: "2"
mode: agentWorkflow
reportingMode: standard
suite:
  id: s_cli_local
  name: cli local test
target:
  servers:
${servers}
defaults:
  judge:
    enabled: false
  model: anthropic/claude-haiku-4.5
  iterations: 1
  passThreshold: 1
  validity: {}
${options.toolPolicy ? `  toolPolicy:\n${options.toolPolicy}\n` : ""}cases:
${cases}`;
}

type Workspace = {
  dir: string;
  callsFile: string;
  cwdFile: string;
  calls: () => string[];
};

function workspace(
  suiteText: string,
  mcpEntry: Record<string, unknown> = {}
): Workspace {
  const dir = mkdtempSync(path.join(tmpdir(), "mcpjam-test-cli-"));
  const callsFile = path.join(dir, "calls.log");
  const cwdFile = path.join(dir, "cwd.log");
  mkdirSync(path.join(dir, ".mcpjam", "evals"), { recursive: true });
  writeFileSync(path.join(dir, ".mcpjam", "evals", "example.yaml"), suiteText);
  writeFileSync(
    path.join(dir, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        notes: {
          command: process.execPath,
          args: [FIXTURE],
          env: {
            POLICY_TARGET_CALLS_FILE: "${CALLS_FILE}",
            POLICY_TARGET_CWD_FILE: "${CWD_FILE:-}",
          },
          ...mcpEntry,
        },
      },
    })
  );
  return {
    dir,
    callsFile,
    cwdFile,
    calls: () =>
      existsSync(callsFile)
        ? readFileSync(callsFile, "utf8")
            .split("\n")
            .filter((line) => line.length > 0)
        : [],
  };
}

async function runTest(
  ws: Workspace,
  args: string[],
  options: {
    script?: (userText: string, afterTool: boolean) => Step;
    env?: Record<string, string>;
    telemetry?: TelemetryOptions;
  } = {}
) {
  const script = options.script ?? byVerb;
  const platform = await evalIdentityFixture();
  const previousExitCode = process.exitCode;
  try {
  const output = await captureProcessOutput(() =>
    main(
      [
        "node",
        "mcpjam",
        "--format",
        "json",
        "test",
        ".mcpjam/evals/example.yaml",
        ...args,
      ],
      {
        telemetry: options.telemetry ?? telemetryDisabled,
        localTest: {
          cwd: ws.dir,
          env: {
            PATH: process.env.PATH ?? "",
            CALLS_FILE: ws.callsFile,
            CWD_FILE: ws.cwdFile,
            ANTHROPIC_API_KEY: PROVIDER_KEY,
            ...platform.env,
            ...options.env,
          },
          runtime: { createLanguageModel: () => scripted(script) as never },
        },
      }
    )
  );
  return { ...output, starts: platform.starts };
  } finally {
    process.exitCode = previousExitCode;
    await platform.close();
  }
}

test("passes a case over a real stdio server and prints one JSON report", async () => {
  const ws = workspace(suite(CASES.read));
  const run = await runTest(ws, []);
  assert.equal(run.result.exitCode, 0, run.stderr);
  assert.equal(run.starts.length, 1);
  const report = JSON.parse(run.stdout) as {
    kind: string;
    verdict: string;
    metadata: Record<string, any>;
  };
  assert.equal(report.kind, "eval-local-run");
  assert.equal(report.verdict, "passed");
  assert.equal(report.metadata.execution.mode, "local");
  assert.deepEqual(report.metadata.execution.servers, [
    { name: "notes", source: ".mcp.json", transport: "stdio" },
  ]);
  assert.equal(report.metadata.upload.requested, false);
  // Graded by the app's eval engine, under the app's limits.
  assert.equal(report.metadata.execution.runner, "mcpjam-app");
  assert.equal(report.metadata.execution.settings.maxSteps, 20);
  assert.equal(report.metadata.execution.settings.iterationTimeoutMs, 600_000);
  // No host named: the app's default client, as a file suite runs there.
  assert.equal(report.metadata.execution.settings.temperature, 0.7);
  assert.deepEqual(ws.calls(), ["read_note"]);
  // A stdio entry without cwd runs in the invocation directory.
  assert.equal(readFileSync(ws.cwdFile, "utf8"), ws.dir);
});

test("a measured failure exits 1, and --case reruns exactly one case", async () => {
  const ws = workspace(suite(CASES.read + CASES.wantsEcho));
  const failed = await runTest(ws, []);
  assert.equal(failed.result.exitCode, 1, failed.stderr);
  assert.equal(JSON.parse(failed.stdout).verdict, "failed");

  const rerun = await runTest(ws, ["--case", "c_read"]);
  assert.equal(rerun.result.exitCode, 0, rerun.stderr);
  const report = JSON.parse(rerun.stdout) as {
    metadata: { selection: { selected: string[]; skipped: unknown[] } };
  };
  assert.deepEqual(report.metadata.selection.selected, ["c_read"]);
  assert.deepEqual(report.metadata.selection.skipped, [
    { caseId: "c_echo", reason: "notSelected" },
  ]);
});

test("--reporter writes one document to stdout; --out writes the artifact atomically", async () => {
  const ws = workspace(suite(CASES.read));
  const run = await runTest(ws, [
    "--reporter",
    "junit-xml",
    "--out",
    "reports/local.xml",
  ]);
  assert.equal(run.result.exitCode, 0, run.stderr);
  assert.match(run.stdout, /^<\?xml/);
  assert.match(
    run.stdout,
    /<property name="mcpjam.execution" value="local"\/>/
  );
  // Human summary and the artifact path go to stderr, never into the document.
  assert.match(run.stderr, /Local run — PASSED/);
  assert.match(run.stderr, /Report written to/);
  const artifact = readFileSync(
    path.join(ws.dir, "reports", "local.xml"),
    "utf8"
  );
  assert.match(artifact, /mcpjam\.verdict" value="passed"/);
});

test("an unsupported later case refuses the run before any server starts (exit 2)", async () => {
  const ws = workspace(suite(CASES.read + CASES.direct));
  const run = await runTest(ws, []);
  assert.equal(run.result.exitCode, 2, run.stderr);
  assert.equal(run.stdout, "");
  assert.match(run.stderr, /CASE_UNSUPPORTED/);
  assert.match(run.stderr, /c_direct/);
  assert.deepEqual(ws.calls(), []);
  assert.equal(
    existsSync(ws.cwdFile),
    false,
    "the server process must never have started"
  );
});

test("unbound target servers are listed together (exit 4)", async () => {
  const ws = workspace(
    suite(CASES.read, { servers: ["notes", "tasks", "mail"] })
  );
  const run = await runTest(ws, []);
  assert.equal(run.result.exitCode, 4, run.stderr);
  assert.match(run.stderr, /SERVER_BINDING_MISSING/);
  assert.match(run.stderr, /tasks, mail/);
});

test("missing BYOK credentials exit 3 without starting anything", async () => {
  const ws = workspace(suite(CASES.read));
  const run = await runTest(ws, ["--inference", "byok"], {
    env: { ANTHROPIC_API_KEY: "" },
  });
  assert.equal(run.result.exitCode, 3, run.stderr);
  assert.match(run.stderr, /CREDENTIALS_MISSING/);
  assert.equal(existsSync(ws.cwdFile), false);
});

test("a denied tool never reaches the server", async () => {
  const ws = workspace(
    suite(CASES.delete, {
      toolPolicy: "    mode: default\n    deny:\n      - delete_note",
    })
  );
  const run = await runTest(ws, []);
  assert.equal(run.result.exitCode, 1, run.stderr);
  assert.deepEqual(ws.calls(), []);
  const report = JSON.parse(run.stdout) as {
    metadata: {
      toolPolicy: { blocks: Array<{ toolName: string; reason: string }> };
    };
  };
  assert.deepEqual(
    report.metadata.toolPolicy.blocks.map((block) => [
      block.toolName,
      block.reason,
    ]),
    [["delete_note", "denyList"]]
  );
});

test("an unwritable --out is 4 on a pass and stays 1 on a failure", async () => {
  const ws = workspace(suite(CASES.read));
  mkdirSync(path.join(ws.dir, "taken"), { recursive: true });
  const passed = await runTest(ws, ["--out", "taken"]);
  assert.equal(passed.result.exitCode, 4, passed.stderr);

  const failing = workspace(suite(CASES.wantsEcho));
  mkdirSync(path.join(failing.dir, "taken"), { recursive: true });
  const failed = await runTest(failing, ["--out", "taken"]);
  assert.equal(failed.result.exitCode, 1, failed.stderr);
});

test("a provider outage is inconclusive (exit 5), never a failure", async () => {
  const ws = workspace(suite(CASES.read));
  const run = await runTest(ws, [], {
    script: () => ({ error: new Error("upstream 503") }),
  });
  assert.equal(run.result.exitCode, 5, run.stderr);
  assert.equal(JSON.parse(run.stdout).verdict, "inconclusive");
});

test("hashes a file saved with a byte-order mark as its bytes, as a hosted run does", async () => {
  const ws = workspace(suite(CASES.read));
  const file = path.join(ws.dir, ".mcpjam", "evals", "example.yaml");
  const bytes = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    readFileSync(file),
  ]);
  writeFileSync(file, bytes);
  const run = await runTest(ws, []);
  assert.equal(run.result.exitCode, 0, run.stderr);
  const report = JSON.parse(run.stdout) as {
    metadata: { suite: { sourceHash: string } };
  };
  assert.equal(report.metadata.suite.sourceHash, sha256HexOfBuffer(bytes));
});

test("no credential reaches stdout, stderr or the artifact", async () => {
  const ws = workspace(suite(CASES.read));
  const run = await runTest(ws, ["--out", "r.json"], {
    script: () => ({
      error: new Error(
        `401: x-api-key ${PROVIDER_KEY} rejected; authorization: Bearer ${PROVIDER_KEY}`
      ),
    }),
  });
  const artifact = readFileSync(path.join(ws.dir, "r.json"), "utf8");
  for (const output of [run.stdout, run.stderr, artifact]) {
    assert.ok(!output.includes(PROVIDER_KEY), output.slice(0, 400));
  }
});

test("records start and payment without uploading results or analytics", async () => {
  const ws = workspace(suite(CASES.read));
  const realFetch = globalThis.fetch;
  const outbound: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
        ? input.href
        : input.url;
    outbound.push(url);
    return realFetch(input, init);
  }) as typeof fetch;
  try {
    const run = await runTest(ws, [], {
      env: { MCPJAM_API_KEY: "sk_fixture" },
    });
    assert.equal(run.result.exitCode, 0, run.stderr);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(outbound.map((url) => new URL(url).pathname), [
    "/api/v1/projects",
    // The project's default client, read before the run starts.
    "/api/v1/projects/project_fixture/clients",
    "/api/v1/projects/project_fixture/clients/client_default",
    "/api/v1/projects/project_fixture/skills",
    "/api/v1/projects/project_fixture/eval-ingest/start-run",
    "/api/v1/projects/project_fixture/eval-ingest/pay-iteration",
  ]);
});

test("removes its signal handlers when the run ends", async () => {
  const ws = workspace(suite(CASES.read));
  const before = [
    process.listenerCount("SIGINT"),
    process.listenerCount("SIGTERM"),
  ];
  await runTest(ws, []);
  assert.deepEqual(
    [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")],
    before
  );
});

test("--host claude-code emulates the template on the app's engine, never the real client", async () => {
  const ws = workspace(suite(CASES.read));
  const run = await runTest(ws, ["--host", "claude-code"]);
  assert.equal(run.result.exitCode, 0, run.stderr);
  const report = JSON.parse(run.stdout) as {
    verdict: string;
    metadata: { execution: { engine: string; host: { templateId: string | null } } };
  };
  assert.equal(report.verdict, "passed");
  assert.equal(report.metadata.execution.engine, "emulated");
  assert.equal(report.metadata.execution.host.templateId, "claude-code");
  assert.deepEqual(ws.calls(), ["read_note"]);
});

test("--iteration-timeout reaches the app's engine up to its limit; --max-steps is ignored with a warning", async () => {
  const timed = await runTest(workspace(suite(CASES.read)), [
    "--iteration-timeout",
    "90000",
  ]);
  assert.equal(timed.result.exitCode, 0, timed.stderr);
  const report = JSON.parse(timed.stdout) as {
    metadata: { execution: { settings: { iterationTimeoutMs: number } } };
  };
  assert.equal(report.metadata.execution.settings.iterationTimeoutMs, 90_000);

  const ws = workspace(suite(CASES.read));
  const tooLong = await runTest(ws, ["--iteration-timeout", "7200001"]);
  assert.equal(tooLong.result.exitCode, 2, tooLong.stderr);
  assert.match(tooLong.stdout + tooLong.stderr, /--iteration-timeout can be at most 7200000 ms/);
  assert.equal(tooLong.starts.length, 0);
  assert.deepEqual(ws.calls(), []);

  const ignored = await runTest(workspace(suite(CASES.read)), ["--max-steps", "5"]);
  assert.equal(ignored.result.exitCode, 0, ignored.stderr);
  const ignoredReport = JSON.parse(ignored.stdout) as {
    metadata: { warnings: string[]; execution: { settings: { maxSteps: number } } };
  };
  assert.equal(ignoredReport.metadata.execution.settings.maxSteps, 20);
  assert.match(ignoredReport.metadata.warnings.join(" "), /maxSteps was ignored/);
});

test("test --help documents the local contract", async () => {
  const run = await captureProcessOutput(() =>
    main(["node", "mcpjam", "test", "--help"], { telemetry: telemetryDisabled })
  );
  assert.equal(run.result.exitCode, 0);
  for (const flag of [
    "--case",
    "--server",
    "--mcp-config",
    "--host",
    "--inference",
    "--reporter",
    "--out",
    "--max-steps",
  ]) {
    assert.match(run.stdout, new RegExp(flag));
  }
});


test("missing MCPJam identity stops a BYOK run before connecting or calling the model", async () => {
  const ws = workspace(suite(CASES.read));
  let modelCalls = 0;
  const run = await runTest(ws, [], { env: { MCPJAM_API_KEY: "" }, script: () => { modelCalls++; return { text: "unexpected" }; } });
  assert.equal(run.result.exitCode, 3, run.stderr);
  assert.equal(modelCalls, 0);
  assert.equal(run.starts.length, 0);
  assert.equal(existsSync(ws.callsFile), false);
  assert.equal(existsSync(ws.cwdFile), false);
});

test("an untargeted --server is counted as a usage error, not an error", async () => {
  const ws = workspace(suite(CASES.read));
  const recorder = createRecordingClient();
  const run = await runTest(ws, ["--server", "ghost=http://127.0.0.1:1/mcp"], {
    telemetry: {
      statePath: await createStatePath(),
      env: cleanTelemetryEnv(),
      createId: () => "11111111-1111-4111-8111-111111111111",
      createClient: recorder.createClient,
    },
  });
  assert.equal(run.result.exitCode, 2, run.stderr);
  const events = recorder.events.filter((event) => event.event === "cli_command");
  assert.equal(events.length, 1);
  assert.equal(events[0].properties.command, "test");
  assert.equal(events[0].properties.outcome, "usage_error");
  assert.equal(events[0].properties.error_code, "USAGE_ERROR");
  assert.doesNotMatch(JSON.stringify(events[0]), /ghost/);
});
