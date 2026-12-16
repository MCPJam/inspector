import { describe, expect, it, vi } from "vitest";
import { EvalReportingError } from "../src/errors.js";
import {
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
        { statusCode: 404, endpoint: "/api/v1/projects/proj_123/eval-ingest/report" }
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
        "mcpjam cloud eval run --file suites/checkout.yaml --project proj_123"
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
});
