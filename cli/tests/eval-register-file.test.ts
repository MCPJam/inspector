import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import test, { describe } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { main } from "../src/index.js";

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
    stdout += Buffer.from(chunk).toString("utf8");
    void rest;
    return true;
  }) as typeof process.stdout.write;

  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    if (typeof chunk === "string") {
      stderr += chunk;
      return true;
    }
    stderr += Buffer.from(chunk).toString("utf8");
    void rest;
    return true;
  }) as typeof process.stderr.write;

  try {
    const result = await fn();
    return { result, stdout, stderr };
  } finally {
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
  }
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  if (chunks.length === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

interface RecordedRequest {
  method: string;
  url: string;
  body: unknown;
}

interface FakeRegisterServer {
  baseUrl: string;
  requests: RecordedRequest[];
  close: () => Promise<void>;
}

async function startFakeRegisterServer(): Promise<FakeRegisterServer> {
  const requests: RecordedRequest[] = [];
  const projectId = "proj_local_stdio";
  const suiteDocId = "suite_doc_1";
  let suiteCreated = false;
  let storedSuite: Record<string, unknown> | null = null;
  let nextCaseNum = 1;
  const cases = new Map<
    string,
    {
      id: string;
      declaredCaseId: string;
      title: string;
      query: string;
    }
  >();

  const server: Server = createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const url = req.url ?? "/";
    const pathname = url.split("?")[0] ?? "/";
    const body =
      method === "POST" || method === "PATCH" || method === "PUT"
        ? await readJsonBody(req)
        : undefined;
    requests.push({ method, url, body });

    const sendJson = (status: number, payload: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };

    if (method === "GET" && pathname === "/projects") {
      return sendJson(200, {
        items: [{ id: projectId, name: "Local Stdio Project" }],
        hasMore: false,
      });
    }

    if (
      method === "GET" &&
      pathname === `/projects/${projectId}/capabilities`
    ) {
      return sendJson(200, { evalVocabulary: "v2" });
    }

    if (
      method === "GET" &&
      pathname === `/projects/${projectId}/eval-suites`
    ) {
      return sendJson(200, { items: [], hasMore: false });
    }

    if (
      method === "POST" &&
      pathname === `/projects/${projectId}/eval-suites/from-file`
    ) {
      const payload = body as Record<string, unknown>;
      const created = !suiteCreated;
      suiteCreated = true;
      storedSuite = {
        id: suiteDocId,
        declaredId: payload.declaredSuiteId,
        projectId,
        name: payload.name,
        description: null,
        declaredSuiteId: payload.declaredSuiteId,
        sourceHash: payload.sourceHash,
        environment: payload.environment ?? { servers: [] },
        defaultConfig: payload.defaultConfig,
        hosts: [],
        environmentIds: [],
        settings: {},
        schedule: {},
      };
      return sendJson(created ? 201 : 200, {
        created,
        suite: storedSuite,
      });
    }

    if (
      method === "GET" &&
      pathname === `/projects/${projectId}/eval-suites/${suiteDocId}/cases`
    ) {
      return sendJson(200, {
        items: [...cases.values()],
        hasMore: false,
      });
    }

    if (
      method === "POST" &&
      pathname === `/projects/${projectId}/eval-suites/${suiteDocId}/cases/batch`
    ) {
      const payload = body as {
        cases: Array<{
          id?: string;
          caseId?: string;
          declaredId?: string;
          declaredCaseId?: string;
          externalCaseId?: string;
          title: string;
          query?: string;
        }>;
      };
      const createdRows = payload.cases.map((entry) => {
        const id = `case_row_${nextCaseNum++}`;
        const declaredId =
          entry.id ??
          entry.caseId ??
          entry.declaredId ??
          entry.declaredCaseId ??
          entry.externalCaseId ??
          "";
        const row = {
          id,
          caseId: declaredId,
          declaredId,
          declaredCaseId: declaredId,
          externalCaseId: declaredId,
          title: entry.title,
          query: entry.query ?? "",
        };
        cases.set(id, row);
        return row;
      });
      return sendJson(201, { created: createdRows, failed: [] });
    }

    const patchMatch = pathname.match(
      new RegExp(
        `^/projects/${projectId}/eval-suites/${suiteDocId}/cases/([^/]+)$`
      )
    );
    if (method === "PATCH" && patchMatch) {
      const rowId = decodeURIComponent(patchMatch[1]);
      const existing = cases.get(rowId);
      if (!existing) {
        return sendJson(404, { code: "NOT_FOUND", message: "Case not found" });
      }
      const payload = body as Record<string, unknown>;
      const updated = {
        ...existing,
        ...(typeof payload.title === "string" ? { title: payload.title } : {}),
        ...(typeof payload.query === "string" ? { query: payload.query } : {}),
      };
      cases.set(rowId, updated);
      return sendJson(200, updated);
    }

    // Any launch, disclosure, billing, or live server/tool lookup must fail loudly.
    return sendJson(500, {
      code: "UNEXPECTED_ROUTE",
      message: `Unexpected request during --register-only: ${method} ${url}`,
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      ),
  };
}

function buildStdioSuiteYaml(cases: Array<{ id: string; title: string; prompt: string }>): string {
  const renderedCases = cases
    .map(
      (c) => `  - id: ${c.id}
    title: ${c.title}
    steps:
      - id: step-1
        kind: prompt
        prompt: "${c.prompt}"
    assertions:
      - type: toolCalledAtLeastOnce
        toolName: echo`
    )
    .join("\n");

  return `schemaVersion: "2"
mode: agentWorkflow
reportingMode: standard
suite:
  id: local-stdio-suite
  name: Local Stdio Suite
target:
  servers:
    - name: local-echo
defaults:
  model: openai/gpt-4o-mini
  iterations: 1
  passThreshold: 1
  validity:
    minEligibleTrials: 1
cases:
${renderedCases}
`;
}

describe("cloud eval run --file --register-only", () => {
  test("registers a local stdio suite without launching, charging, or sending local secrets, and re-registering adds a new case to the same suite", async () => {
    const fake = await startFakeRegisterServer();
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "mcpjam-register-only-"));
    const suitePath = path.join(tmpDir, "suite.yaml");
    const mcpConfigPath = path.join(tmpDir, "mcp.json");
    const secretToken = "local_stdio_secret_token_999";
    const secretHeader = "local_header_secret_888";

    try {
      await writeFile(
        mcpConfigPath,
        JSON.stringify({
          mcpServers: {
            "local-echo": {
              command: "node",
              args: ["./server.js", "--token", secretToken],
              env: { API_SECRET: secretToken },
              headers: { Authorization: `Bearer ${secretHeader}` },
            },
          },
        }),
        "utf8"
      );

      await writeFile(
        suitePath,
        buildStdioSuiteYaml([
          { id: "echo-hello", title: "Echo hello", prompt: "Echo hello" },
        ]),
        "utf8"
      );

      const firstRun = await captureProcessOutput(() =>
        main([
          "node",
          "mcpjam",
          "--format",
          "human",
          "cloud",
          "eval",
          "run",
          "--file",
          suitePath,
          "--project",
          "proj_local_stdio",
          "--register-only",
          "--api-key",
          "sk_test_register_only",
          "--api-url",
          fake.baseUrl,
        ])
      );

      assert.equal(firstRun.result.exitCode, 0, firstRun.stderr);
      assert.match(firstRun.stdout, /Registered suite Local Stdio Suite \(suite_doc_1, suite\.id=local-stdio-suite\)/);
      assert.match(firstRun.stdout, /1 case \(1 created, 0 updated, 0 deleted\)/);
      assert.match(
        firstRun.stdout,
        /Next: mcpjam test .*suite\.yaml --project proj_local_stdio --upload/
      );
      assert.doesNotMatch(firstRun.stderr, /idempotency key/i);
      assert.doesNotMatch(firstRun.stdout + firstRun.stderr, /disclosure/i);

      // Verify no launch, disclosure, billing, or cloud server/tool lookup occurred.
      for (const req of fake.requests) {
        assert.doesNotMatch(req.url, /\/runs\b/);
        assert.doesNotMatch(req.url, /disclosure/i);
        assert.doesNotMatch(req.url, /\/servers\b/);
        assert.doesNotMatch(req.url, /\/tools\b/);
        const serialized = JSON.stringify(req.body ?? "");
        assert.equal(serialized.includes(secretToken), false);
        assert.equal(serialized.includes(secretHeader), false);
        assert.equal(serialized.includes('"command"'), false);
        assert.equal(serialized.includes('"args"'), false);
        assert.equal(serialized.includes('"env"'), false);
        assert.equal(serialized.includes('"headers"'), false);
      }

      const fromFileReq = fake.requests.find((req) =>
        req.url.endsWith("/eval-suites/from-file")
      );
      assert.ok(fromFileReq);
      assert.deepEqual(
        (fromFileReq.body as { environment?: unknown }).environment,
        { servers: ["local-echo"] }
      );

      // Add a second case and register again — must update the same suite.
      await writeFile(
        suitePath,
        buildStdioSuiteYaml([
          { id: "echo-hello", title: "Echo hello", prompt: "Echo hello" },
          { id: "echo-world", title: "Echo world", prompt: "Echo world" },
        ]),
        "utf8"
      );

      const secondRun = await captureProcessOutput(() =>
        main([
          "node",
          "mcpjam",
          "--format",
          "json",
          "cloud",
          "eval",
          "run",
          "--file",
          suitePath,
          "--project",
          "proj_local_stdio",
          "--register-only",
          "--api-key",
          "sk_test_register_only",
          "--api-url",
          fake.baseUrl,
        ])
      );

      assert.equal(secondRun.result.exitCode, 0, secondRun.stderr);
      const parsed = JSON.parse(secondRun.stdout) as {
        registered: boolean;
        created: boolean;
        suite: { id: string; declaredSuiteId: string };
        cases: { total: number; created: number; updated: number; deleted: number };
        nextCommand: string;
      };
      assert.equal(parsed.registered, true);
      assert.equal(parsed.created, false);
      assert.equal(parsed.suite.id, "suite_doc_1");
      assert.equal(parsed.suite.declaredSuiteId, "local-stdio-suite");
      assert.deepEqual(parsed.cases, {
        total: 2,
        enabled: 2,
        created: 1,
        updated: 1,
        deleted: 0,
      });
      assert.match(
        parsed.nextCommand,
        /^mcpjam test .*suite\.yaml --project proj_local_stdio --upload$/
      );
    } finally {
      await fake.close();
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("rejects --register-only without --file or with launch-only flags", async () => {
    const missingFile = await captureProcessOutput(() =>
      main([
        "node",
        "mcpjam",
        "cloud",
        "eval",
        "run",
        "--suite",
        "suite_1",
        "--register-only",
      ])
    );
    assert.equal(missingFile.result.exitCode, 2);
    assert.match(missingFile.stderr, /--register-only requires --file/);

    const withWait = await captureProcessOutput(() =>
      main([
        "node",
        "mcpjam",
        "cloud",
        "eval",
        "run",
        "--file",
        "suite.yaml",
        "--register-only",
        "--wait",
      ])
    );
    assert.equal(withWait.result.exitCode, 2);
    assert.match(withWait.stderr, /--register-only cannot be combined with launch-only flags: --wait/);
  });

  test("refuses iterations above the case API cap before writing the suite", async () => {
    const fake = await startFakeRegisterServer();
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "mcpjam-register-cap-"));
    const suitePath = path.join(tmpDir, "suite.yaml");
    try {
      await writeFile(
        suitePath,
        buildStdioSuiteYaml([
          { id: "echo-hello", title: "Echo hello", prompt: "Echo hello" },
        ]).replace("iterations: 1", "iterations: 11"),
        "utf8"
      );

      const out = await captureProcessOutput(() =>
        main([
          "node",
          "mcpjam",
          "cloud",
          "eval",
          "run",
          "--file",
          suitePath,
          "--project",
          "proj_local_stdio",
          "--register-only",
          "--api-key",
          "sk_test_register_only",
          "--api-url",
          fake.baseUrl,
        ])
      );

      assert.equal(out.result.exitCode, 2);
      assert.match(out.stderr, /REPETITIONS_CAP/);
      assert.equal(
        fake.requests.some((req) => req.url.endsWith("/eval-suites/from-file")),
        false
      );
    } finally {
      await fake.close();
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("refuses defaults.toolPolicy before writing the suite and omits --project from Next when not passed", async () => {
    const fake = await startFakeRegisterServer();
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "mcpjam-register-policy-"));
    const suitePath = path.join(tmpDir, "suite.yaml");
    try {
      await writeFile(
        suitePath,
        buildStdioSuiteYaml([
          { id: "echo-hello", title: "Echo hello", prompt: "Echo hello" },
        ]).replace("cases:", "  toolPolicy:\n    mode: readOnly\ncases:"),
        "utf8"
      );

      const refused = await captureProcessOutput(() =>
        main([
          "node",
          "mcpjam",
          "cloud",
          "eval",
          "run",
          "--file",
          suitePath,
          "--project",
          "proj_local_stdio",
          "--register-only",
          "--api-key",
          "sk_test_register_only",
          "--api-url",
          fake.baseUrl,
        ])
      );

      assert.equal(refused.result.exitCode, 2);
      assert.match(refused.stderr, /TOOL_POLICY_UNSUPPORTED/);
      assert.equal(
        fake.requests.some((req) => req.url.endsWith("/eval-suites/from-file")),
        false
      );

      await writeFile(
        suitePath,
        buildStdioSuiteYaml([
          { id: "echo-hello", title: "Echo hello", prompt: "Echo hello" },
        ]),
        "utf8"
      );

      const noProject = await captureProcessOutput(() =>
        main([
          "node",
          "mcpjam",
          "--format",
          "json",
          "cloud",
          "eval",
          "run",
          "--file",
          suitePath,
          "--register-only",
          "--api-key",
          "sk_test_register_only",
          "--api-url",
          fake.baseUrl,
        ])
      );

      assert.equal(noProject.result.exitCode, 0, noProject.stderr);
      const parsed = JSON.parse(noProject.stdout) as { nextCommand: string };
      assert.match(parsed.nextCommand, /^mcpjam test .*suite\.yaml --upload$/);
    } finally {
      await fake.close();
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
