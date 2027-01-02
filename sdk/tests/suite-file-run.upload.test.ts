import { describe, expect, it, vi } from "vitest";
import { EvalReportingError } from "../src/errors.js";
import {
  addServerConfigSecrets,
  createSecretScrubber,
  scrubEvalResultInput,
} from "../src/suite-file-run/secrets.js";
import {
  buildEvalIterationsCommand,
  buildEvalTraceCommand,
  buildRegisterSuiteCommand,
  uploadLocalEvalRun,
  type LocalEvalRunUploadContext,
} from "../src/suite-file-run/upload.js";

function baseContext(
  overrides: Partial<LocalEvalRunUploadContext> = {}
): LocalEvalRunUploadContext {
  return {
    suiteId: "checkout-smoke",
    suiteName: "Checkout Smoke",
    filePath: "suites/checkout.yaml",
    projectId: "proj_123",
    baseUrl: "https://app.mcpjam.com",
    getAuth: async () => "tok_test",
    serverNames: ["shop"],
    expectedIterations: 1,
    results: [
      {
        caseId: "c_1",
        caseTitle: "adds item",
        passed: true,
        trace: {
          messages: [
            { role: "user", content: "Add item" },
            { role: "assistant", content: "Added" },
          ],
        },
      },
    ],
    ...overrides,
  };
}

describe("uploadLocalEvalRun", () => {
  it("uploads bound strictly by declaredSuiteId without sending suiteName", async () => {
    const reporter = vi.fn(async () => ({
      suiteId: "suite_db_1",
      runId: "run_db_1",
      projectId: "proj_123",
      url: "https://app.mcpjam.com/evals/suite_db_1/runs/run_db_1?project=proj_123",
      status: "completed" as const,
      result: "passed" as const,
      summary: { total: 1, passed: 1, failed: 0, passRate: 100 },
    }));

    const outcome = await uploadLocalEvalRun(baseContext(), reporter);

    expect(reporter).toHaveBeenCalledTimes(1);
    const call = reporter.mock.calls[0]![0];
    expect(call.declaredSuiteId).toBe("checkout-smoke");
    expect(call.suiteName).toBeUndefined();
    expect(call.project).toBe("proj_123");
    expect(call.suppressRunUrlLog).toBe(true);

    expect(outcome).toEqual({
      status: "uploaded",
      runId: "run_db_1",
      suiteId: "suite_db_1",
      projectId: "proj_123",
      url: "https://app.mcpjam.com/evals/suite_db_1/runs/run_db_1?project=proj_123",
      traceCommand: buildEvalTraceCommand("run_db_1", "proj_123"),
    });
  });

  it("keeps run local with fix command when suite.id does not resolve (404)", async () => {
    const reporter = vi.fn(async () => {
      throw new EvalReportingError(
        'DECLARED_SUITE_NOT_FOUND: Suite "checkout-smoke" was not found in this project.',
        {
          statusCode: 404,
          endpoint: "/api/v1/projects/proj_123/eval-ingest/report",
        }
      );
    });

    const outcome = await uploadLocalEvalRun(baseContext(), reporter);

    expect(outcome.status).toBe("keptLocal");
    if (outcome.status === "keptLocal") {
      expect(outcome.reason).toBe("suiteNotFound");
      expect(outcome.fixCommand).toBe(
        buildRegisterSuiteCommand("suites/checkout.yaml", "proj_123")
      );
      expect(outcome.message).toContain("checkout-smoke");
      expect(outcome.message).toContain("proj_123");
      expect(outcome.message).toContain(
        "mcpjam cloud eval run --file suites/checkout.yaml --project proj_123 --register-only"
      );
    }
  });

  it("keeps run local when suite.id is missing without calling reporter", async () => {
    const reporter = vi.fn();
    const outcome = await uploadLocalEvalRun(
      baseContext({ suiteId: "" }),
      reporter
    );

    expect(reporter).not.toHaveBeenCalled();
    expect(outcome.status).toBe("keptLocal");
    if (outcome.status === "keptLocal") {
      expect(outcome.reason).toBe("missingSuiteId");
      expect(outcome.message).toContain("suite.id");
      expect(outcome.message).toContain("mcpjam cloud eval run --file");
      expect(outcome.message).toContain("--register-only");
    }
  });

  it("keeps run local when credentials are missing without calling reporter", async () => {
    const reporter = vi.fn();
    const outcome = await uploadLocalEvalRun(
      baseContext({ getAuth: undefined }),
      reporter
    );

    expect(reporter).not.toHaveBeenCalled();
    expect(outcome.status).toBe("keptLocal");
    if (outcome.status === "keptLocal") {
      expect(outcome.reason).toBe("missingCredentials");
      expect(outcome.message).toContain("mcpjam cloud login");
    }
  });

  it("treats a generic 404 without DECLARED_SUITE_NOT_FOUND as uploadFailed, not suiteNotFound", async () => {
    const reporter = vi.fn(async () => {
      throw new EvalReportingError(
        "Project not found at /api/v1/projects/proj_wrong/eval-ingest/report",
        {
          statusCode: 404,
          endpoint: "/api/v1/projects/proj_wrong/eval-ingest/report",
        }
      );
    });

    const outcome = await uploadLocalEvalRun(baseContext(), reporter);

    expect(outcome.status).toBe("keptLocal");
    if (outcome.status === "keptLocal") {
      expect(outcome.reason).toBe("uploadFailed");
      expect(outcome.fixCommand).toBeUndefined();
      expect(outcome.message).toContain("upload failed");
    }
  });

  it("classifies 404 with code=DECLARED_SUITE_NOT_FOUND (even when omitted from message) as suiteNotFound", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            code: "DECLARED_SUITE_NOT_FOUND",
            message: "Suite was not found in this project.",
          }),
          { status: 404, headers: { "content-type": "application/json" } }
        )
    ) as typeof fetch;

    try {
      const outcome = await uploadLocalEvalRun(baseContext());
      expect(outcome.status).toBe("keptLocal");
      if (outcome.status === "keptLocal") {
        expect(outcome.reason).toBe("suiteNotFound");
        expect(outcome.fixCommand).toBe(
          buildRegisterSuiteCommand("suites/checkout.yaml", "proj_123")
        );
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("classifies 409 with DECLARED_SUITE_CASE_NOT_FOUND as caseNotFound with re-register command", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            code: "DECLARED_SUITE_CASE_NOT_FOUND",
            message:
              'Case "c_new" is not registered in suite "checkout-smoke".',
          }),
          { status: 409, headers: { "content-type": "application/json" } }
        )
    ) as typeof fetch;

    try {
      const outcome = await uploadLocalEvalRun(baseContext());
      expect(outcome.status).toBe("keptLocal");
      if (outcome.status === "keptLocal") {
        expect(outcome.reason).toBe("caseNotFound");
        expect(outcome.fixCommand).toBe(
          buildRegisterSuiteCommand("suites/checkout.yaml", "proj_123")
        );
        expect(outcome.message).toContain("Re-register it first with");
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("reuses the same externalRunId across retried uploadLocalEvalRun calls", async () => {
    const seenExternalRunIds: Array<string | undefined> = [];
    const reporter = vi.fn(async (input) => {
      seenExternalRunIds.push(input.externalRunId);
      if (seenExternalRunIds.length === 1) {
        throw new Error("transient network timeout");
      }
      return {
        suiteId: "suite_db_1",
        runId: "run_db_1",
        projectId: "proj_123",
        status: "completed" as const,
        result: "passed" as const,
        summary: { total: 1, passed: 1, failed: 0, passRate: 100 },
      };
    });

    const context = baseContext({ externalRunId: "local-run-uuid-1" });
    const first = await uploadLocalEvalRun(context, reporter);
    const second = await uploadLocalEvalRun(context, reporter);

    expect(first.status).toBe("keptLocal");
    expect(second.status).toBe("uploaded");
    expect(seenExternalRunIds).toEqual([
      "local-run-uuid-1",
      "local-run-uuid-1",
    ]);
  });

  it("builds iterations command alongside trace command", () => {
    expect(buildEvalIterationsCommand("run_1", "proj_1")).toBe(
      "mcpjam cloud eval iterations --run run_1 --project proj_1"
    );
    expect(buildEvalTraceCommand("run_1", "proj_1")).toBe(
      "mcpjam cloud eval trace --run run_1 --iteration <iteration-id> --project proj_1"
    );
    expect(buildRegisterSuiteCommand("suites/a.yaml", "proj_1")).toBe(
      "mcpjam cloud eval run --file suites/a.yaml --project proj_1 --register-only"
    );
  });
});

describe("secret scrubbing for uploaded results", () => {
  it("redacts stdio args, percent-encoded URL tokens, JSON-escaped passwords, and Basic auth payloads", () => {
    const scrubber = createSecretScrubber();
    const argSecret = "arg_secret_987654321";
    const eqArgSecret = "eq_secret_abcdef1234";
    const urlToken = "tok+slash/plus=secret";
    const jsonPass = 'p@ss"with\\quotes';
    const basicPass = "basic_pass_54321";
    const basicPayload = Buffer.from(`alice:${basicPass}`).toString("base64");

    addServerConfigSecrets(scrubber, {
      command: "node",
      args: ["server.js", "--api-key", argSecret, `--token=${eqArgSecret}`],
      url: `https://svc.example.test/mcp?api_key=${encodeURIComponent(urlToken)}`,
      env: {
        DB_PASS: jsonPass,
      },
      requestInit: {
        headers: {
          Authorization: `Basic ${basicPayload}`,
        },
      },
    });

    const echoed = JSON.stringify({
      fromArg: argSecret,
      fromEqArg: eqArgSecret,
      fromEncodedUrl: encodeURIComponent(urlToken),
      fromRawUrl: urlToken,
      fromJsonPass: jsonPass,
      fromBasicHeader: `Basic ${basicPayload}`,
      fromBasicDecoded: basicPass,
    });

    const scrubbed = scrubber.scrub(echoed);
    expect(scrubbed).not.toContain(argSecret);
    expect(scrubbed).not.toContain(eqArgSecret);
    expect(scrubbed).not.toContain(urlToken);
    expect(scrubbed).not.toContain(encodeURIComponent(urlToken));
    expect(scrubbed).not.toContain(jsonPass);
    expect(scrubbed).not.toContain(JSON.stringify(jsonPass).slice(1, -1));
    expect(scrubbed).not.toContain(basicPayload);
    expect(scrubbed).not.toContain(basicPass);
  });

  it("preserves tool names and identity fields even when a secret matches part of a tool name", () => {
    const scrubber = createSecretScrubber();
    addServerConfigSecrets(scrubber, {
      env: {
        POSTGRES_PASSWORD: "postgres",
      },
    });

    const dsn = [
      "postgres",
      "ql://",
      "user",
      ":",
      "postgres",
      "@db.local/app",
    ].join("");
    const scrubbed = scrubEvalResultInput(scrubber, {
      caseId: "postgres_smoke",
      caseTitle: "Runs postgres_query",
      passed: true,
      actualToolCalls: [
        {
          toolName: "postgres_query",
          arguments: { dsn },
        },
      ],
      trace: {
        messages: [
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "call_postgres_1",
                toolName: "postgres_query",
                input: { password: "postgres" },
              },
            ],
          },
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: "call_postgres_1",
                toolName: "postgres_query",
                output: "connected with postgres",
              },
            ],
          },
        ],
      },
    });

    expect(scrubbed.caseId).toBe("postgres_smoke");
    expect(scrubbed.actualToolCalls?.[0]?.toolName).toBe("postgres_query");
    expect(
      JSON.stringify(scrubbed.actualToolCalls?.[0]?.arguments)
    ).not.toContain("postgres");
    const traceJson = JSON.stringify(scrubbed.trace);
    expect(traceJson).toContain('"toolName":"postgres_query"');
    expect(traceJson).toContain('"toolCallId":"call_postgres_1"');
    expect(traceJson).toContain("connected with [REDACTED]");
  });

  it("redacts secrets under id, name, and status inside tool call inputs and tool result outputs", () => {
    const scrubber = createSecretScrubber();
    const secret = "top_secret_val_987654";
    addServerConfigSecrets(scrubber, {
      env: { API_SECRET: secret },
    });

    const scrubbed = scrubEvalResultInput(scrubber, {
      caseId: "c_nested",
      caseTitle: "Nested tool payload redaction",
      passed: true,
      trace: {
        messages: [
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "call_nested_1",
                toolName: "lookup_record",
                input: {
                  id: secret,
                  name: secret,
                  status: secret,
                },
              },
            ],
          },
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: "call_nested_1",
                toolName: "lookup_record",
                output: {
                  structuredContent: {
                    id: secret,
                    name: secret,
                    status: secret,
                  },
                },
              },
            ],
          },
        ],
        spans: [
          {
            id: "span_1",
            name: "lookup_record",
            category: "tool",
            status: "ok",
            startMs: 0,
            endMs: 5,
            toolCallId: "call_nested_1",
            toolName: "lookup_record",
          },
        ],
      },
    });

    const traceJson = JSON.stringify(scrubbed.trace);
    expect(traceJson).not.toContain(secret);
    expect(traceJson).toContain('"toolName":"lookup_record"');
    expect(traceJson).toContain('"toolCallId":"call_nested_1"');
    expect(traceJson).toContain('"id":"span_1"');
    expect(traceJson).toContain('"status":"ok"');
    expect(traceJson).toContain(
      '"input":{"id":"[REDACTED]","name":"[REDACTED]","status":"[REDACTED]"}'
    );
    expect(traceJson).toContain(
      '"structuredContent":{"id":"[REDACTED]","name":"[REDACTED]","status":"[REDACTED]"}'
    );
  });

  it("preserves widget HTML scripts while redacting known secret values", () => {
    const scrubber = createSecretScrubber();
    const apiSecret = "widget_secret_tok_424242";
    addServerConfigSecrets(scrubber, {
      env: { API_SECRET: apiSecret },
    });

    const widgetHtml = [
      "<!doctype html><html><body><div id='root'></div><script>",
      'function onKeyDown(e){if(e.code==="Enter"){submit()}}',
      'const hdrs = { Authorization: "Bearer public-example", cookie: "theme=dark", next: true };',
      `const leaked = "${apiSecret}";`,
      "</script></body></html>",
    ].join("\n");

    const scrubbed = scrubEvalResultInput(scrubber, {
      caseId: "widget_render",
      caseTitle: "Renders widget",
      passed: true,
      widgetSnapshots: [
        {
          toolCallId: "call_widget_1",
          toolName: "render_card",
          protocol: "mcp-apps",
          serverId: "demo",
          resourceUri: "ui://card",
          toolMetadata: { note: `token=${apiSecret}` },
          widgetHtml,
        },
      ],
    });

    const outHtml = scrubbed.widgetSnapshots?.[0]?.widgetHtml ?? "";
    expect(outHtml).toContain('if(e.code==="Enter"){submit()}');
    expect(outHtml).toContain(
      'const hdrs = { Authorization: "Bearer public-example", cookie: "theme=dark", next: true };'
    );
    expect(outHtml).not.toContain(apiSecret);
    expect(outHtml).toContain('const leaked = "[REDACTED]";');
    expect(
      JSON.stringify(scrubbed.widgetSnapshots?.[0]?.toolMetadata)
    ).not.toContain(apiSecret);
  });
});
