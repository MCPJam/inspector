import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EvalReportingError } from "../../src/errors.js";
import { createEvalRunReporter } from "../../src/eval-run-reporter.js";
import type { EvalResultInput } from "../../src/eval-reporting-types.js";
import {
  reportEvalResults,
  reportEvalResultsSafely,
} from "../../src/report-eval-results.js";
import { uploadEvalArtifact } from "../../src/upload-eval-artifact.js";
import { startFakeMcpjam } from "./fixtures/fake-mcpjam.js";

const RESULTS: EvalResultInput[] = [
  { caseTitle: "adds", passed: true },
  { caseTitle: "divides", passed: false, error: "expected 2, got 3" },
];

const MIXED_SUMMARY = { total: 2, passed: 1, failed: 1, passRate: 0.5 };

describe("reporting against the fake MCPJam backend", () => {
  let mcpjam: Awaited<ReturnType<typeof startFakeMcpjam>>;
  const target = () => ({ apiKey: "sk_test_fixture", baseUrl: mcpjam.baseUrl });
  const paths = () => mcpjam.calls.reports.map((report) => report.path);

  beforeEach(async () => {
    mcpjam = await startFakeMcpjam();
    // Each acknowledged upload prints its run link.
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await mcpjam.close();
  });

  describe.each([
    ["reportEvalResults", reportEvalResults],
    ["reportEvalResultsSafely", reportEvalResultsSafely],
  ] as const)("%s", (_name, report) => {
    it("sends no HTTP requests when reporting is disabled, even in strict mode", async () => {
      const output = await report({
        ...target(),
        suiteName: "local calculator",
        results: RESULTS,
        enabled: false,
        strict: true,
      });

      expect(mcpjam.calls).toMatchObject({ reports: [], other: [] });
      expect(output).toBeNull();
    });

    it.each([{}, { enabled: true }] as const)(
      "uploads results with reporting options %j",
      async (options) => {
        const output = await report({
          ...target(),
          suiteName: "calculator",
          results: RESULTS,
          ...options,
        });

        expect(output).toMatchObject({ runId: "run_1", summary: MIXED_SUMMARY });
        expect(mcpjam.calls.reports).toMatchObject([
          { path: "report", status: 200, body: { results: RESULTS } },
        ]);
      }
    );
  });

  it("files a one-shot report and answers with a summary of what it got", async () => {
    const output = await reportEvalResults({
      ...target(),
      suiteName: "calculator",
      results: RESULTS,
    });

    expect(output).toMatchObject({
      suiteId: "suite_1",
      runId: "run_1",
      projectId: "default",
      status: "completed",
      result: "failed",
      summary: MIXED_SUMMARY,
    });
    expect(output.warnings).toBeUndefined();
    expect(mcpjam.calls.reports).toMatchObject([
      {
        path: "report",
        project: "default",
        status: 200,
        body: {
          suiteName: "calculator",
          results: [
            { caseTitle: "adds", passed: true },
            { caseTitle: "divides", passed: false },
          ],
        },
      },
    ]);
  });

  it("advertises run metadata, so a runName reaches the backend", async () => {
    const output = await reportEvalResults({
      ...target(),
      project: "proj_7",
      suiteName: "calculator",
      runName: "nightly",
      passCriteria: { minimumPassRate: 50 },
      results: RESULTS,
    });

    expect(output).toMatchObject({ projectId: "proj_7", result: "passed" });
    expect(output.warnings).toBeUndefined();
    expect(paths()).toEqual(["capabilities", "report"]);
    expect(mcpjam.calls.reports[1]).toMatchObject({
      project: "proj_7",
      body: { runName: "nightly" },
    });
  });

  it("refuses a key that is not an sk_ key", async () => {
    await expect(
      reportEvalResults({
        ...target(),
        apiKey: "mcpjam_legacy",
        suiteName: "calculator",
        results: RESULTS,
      })
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it("reportEvalResultsSafely returns null when the backend refuses", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mcpjam.failNext(400);

    await expect(
      reportEvalResultsSafely({
        ...target(),
        suiteName: "calculator",
        results: RESULTS,
      })
    ).resolves.toBeNull();

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("eval reporting failed")
    );
    expect(mcpjam.calls.reports).toMatchObject([
      { path: "report", status: 400 },
    ]);
  });

  it("reportEvalResultsSafely retries a 5xx and returns the run", async () => {
    mcpjam.failNext(503);

    const output = await reportEvalResultsSafely({
      ...target(),
      suiteName: "calculator",
      results: RESULTS,
    });

    expect(output).toMatchObject({ runId: "run_1", summary: MIXED_SUMMARY });
    expect(mcpjam.calls.reports.map((report) => report.status)).toEqual([
      503, 200,
    ]);
  });

  it("strict reportEvalResultsSafely throws the refusal instead", async () => {
    mcpjam.failNext(422);

    await expect(
      reportEvalResultsSafely({
        ...target(),
        suiteName: "calculator",
        strict: true,
        results: RESULTS,
      })
    ).rejects.toBeInstanceOf(EvalReportingError);
  });

  it("streams a run through runs/start, runs/iterations and runs/finalize", async () => {
    const reporter = createEvalRunReporter({
      ...target(),
      suiteName: "streamed",
      strict: true,
    });

    reporter.add(RESULTS[0]);
    await reporter.flush();
    expect(paths()).toEqual(["runs/start", "runs/iterations"]);

    await reporter.record(RESULTS[1]);
    const output = await reporter.finalize();

    expect(paths()).toEqual([
      "runs/start",
      "runs/iterations",
      "runs/iterations",
      "runs/finalize",
    ]);
    expect(output).toMatchObject({
      suiteId: "suite_1",
      runId: "run_1",
      status: "completed",
      result: "failed",
      summary: MIXED_SUMMARY,
    });
    expect(reporter.getReportingAccounting()).toEqual({
      accepted: 2,
      acknowledged: 2,
      pending: 0,
    });
    expect(mcpjam.calls.reports[0].body).toMatchObject({
      suiteName: "streamed",
    });
    expect(mcpjam.calls.reports.at(-1)?.body).toMatchObject({
      runId: "run_1",
    });
  });

  it("stores widget HTML too large to send inline through artifacts", async () => {
    const widgetHtml = `<html>${"x".repeat(1024 * 1024)}</html>`;
    const output = await reportEvalResults({
      ...target(),
      suiteName: "widgets",
      results: [
        {
          caseTitle: "renders",
          passed: true,
          widgetSnapshots: [
            {
              toolCallId: "call_1",
              toolName: "show",
              protocol: "mcp-apps",
              serverId: "app",
              resourceUri: "ui://app/show",
              toolMetadata: {},
              widgetCsp: null,
              widgetPermissions: null,
              widgetPermissive: false,
              prefersBorder: false,
              widgetHtml,
            },
          ],
        },
      ],
    });

    expect(output).toMatchObject({ runId: "run_1", result: "passed" });
    expect(paths()).toEqual(["artifacts", "report"]);
    expect(mcpjam.calls.reports[0].body).toBe(widgetHtml);
    expect(mcpjam.calls.reports[1].body).toMatchObject({
      results: [{ widgetSnapshots: [{ widgetHtmlBlobId: "storage_1" }] }],
    });
  });

  it("serves calls and failure injection over HTTP for other processes", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const armed = await fetch(`${mcpjam.baseUrl}/__fail-next`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: 403 }),
    });
    expect(await armed.json()).toEqual({ ok: true, pending: 1 });

    await expect(
      reportEvalResultsSafely({
        ...target(),
        suiteName: "calculator",
        results: RESULTS,
      })
    ).resolves.toBeNull();

    const calls = await (await fetch(`${mcpjam.baseUrl}/__calls`)).json();
    expect(calls).toMatchObject({
      startRuns: 0,
      payments: 0,
      other: [],
      reports: [{ path: "report", status: 403 }],
    });
  });

  it("uploads a JUnit XML artifact as its parsed results", async () => {
    // Paired elements only: the parser merges a self-closing <testcase/> into
    // the paired <testcase> after it, which is a parser bug, not this fixture.
    const junit = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<testsuite name="calculator" tests="2" failures="1">',
      '  <testcase classname="calculator" name="adds" time="0.012"></testcase>',
      '  <testcase classname="calculator" name="divides" time="0.034">',
      '    <failure message="expected 2, got 3"/>',
      "  </testcase>",
      "</testsuite>",
    ].join("\n");

    const output = await uploadEvalArtifact({
      ...target(),
      suiteName: "junit",
      format: "junit-xml",
      artifact: junit,
    });

    expect(output).toMatchObject({
      runId: "run_1",
      status: "completed",
      summary: MIXED_SUMMARY,
    });
    expect(mcpjam.calls.reports).toMatchObject([
      {
        path: "report",
        body: {
          suiteName: "junit",
          results: [
            { caseTitle: "calculator::adds", passed: true, durationMs: 12 },
            {
              caseTitle: "calculator::divides",
              passed: false,
              durationMs: 34,
            },
          ],
        },
      },
    ]);
  });
});
