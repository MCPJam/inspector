import { describe, expect, it } from "vitest";
import {
  formatEvalCostUsd,
  formatEvalRunCostLine,
  summarizeEvalRunCost,
  type EvalRunCostIterationInput,
} from "../src/eval-run-cost.js";
import { formatRunSummaryTable } from "../src/eval-summary.js";
import { PromptResult } from "../src/PromptResult.js";
import {
  buildLocalEvalRunReport,
  formatLocalEvalRunSummary,
} from "../src/suite-file-run/report.js";
import { formatEvalRunCostLine as actionFormatEvalRunCostLine } from "../../actions/evals/report.mjs";

function priced(
  estimatedCostUsd: number,
  source: "gateway_pricing" | "sdk_runner" = "gateway_pricing"
): EvalRunCostIterationInput {
  return {
    usage: {
      estimatedCostUsd,
      costBasis: {
        status: source === "sdk_runner" ? "provider_reported" : "estimated",
        source,
      },
    },
  };
}

function unpricedHosted(
  reason: "no_pricing" | "no_tokens" | "harness_mixed_models" | "byok" = "no_pricing"
): EvalRunCostIterationInput {
  return {
    usage: {
      costBasis: {
        status: "not_reported",
        reason,
      },
    },
  };
}

describe("eval-run-cost", () => {
  const parityCases: Array<{
    name: string;
    iterations: EvalRunCostIterationInput[];
    complete?: boolean;
    expected: string;
  }> = [
    {
      name: "full priced run",
      iterations: [priced(0.02), priced(0.02), priced(0.02)],
      expected: "Estimated cost: $0.06",
    },
    {
      name: "sub-cent priced run",
      iterations: [priced(0.0021), priced(0.0021)],
      expected: "Estimated cost: $0.0042",
    },
    {
      name: "tiny positive cost never rounds to $0.00 or $0.0000",
      iterations: [priced(0.00001)],
      expected: "Estimated cost: <$0.0001",
    },
    {
      name: "partial coverage without confirmed own-key",
      iterations: [
        priced(0.01),
        priced(0.01),
        priced(0.01),
        priced(0.01),
        unpricedHosted("no_pricing"),
        unpricedHosted("harness_mixed_models"),
      ],
      expected: "Estimated cost: $0.04 (4 of 6 iterations priced)",
    },
    {
      name: "confirmed mix of priced and own-key iterations",
      iterations: [
        priced(0.01),
        priced(0.01),
        priced(0.01),
        priced(0.01),
        { billingRail: "byok" },
        { billingRail: "byok" },
        { billingRail: "byok" },
      ],
      expected: "Estimated cost: $0.04 (4 of 7 priced; 3 used your own model key)",
    },
    {
      name: "confirmed own-key run",
      iterations: [{ billingRail: "byok" }, { billingRail: "byok" }],
      expected: "Cost: not priced (you used your own model key)",
    },
    {
      name: "hosted no_pricing does not claim own-key",
      iterations: [unpricedHosted("no_pricing"), unpricedHosted("no_pricing")],
      expected: "Cost: not priced",
    },
    {
      name: "hosted no_tokens and missing usage",
      iterations: [unpricedHosted("no_tokens"), {}],
      expected: "Cost: not priced",
    },
    {
      name: "empty iteration list",
      iterations: [],
      expected: "Cost: not priced",
    },
    {
      name: "local or unreported SDK run on mcpjam/*",
      iterations: [{ billingRail: "mcpjam" }, { billingRail: "mcpjam" }],
      expected: "Cost: unavailable",
    },
    {
      name: "full priced run including runner-reported cost",
      iterations: [priced(0.03, "gateway_pricing"), priced(0.03, "sdk_runner")],
      expected: "Estimated cost: $0.06 (includes runner-reported)",
    },
    {
      name: "partial priced run including runner-reported cost",
      iterations: [
        priced(0.02, "sdk_runner"),
        priced(0.02, "gateway_pricing"),
        unpricedHosted("no_pricing"),
      ],
      expected:
        "Estimated cost: $0.04 (2 of 3 iterations priced; includes runner-reported)",
    },
    {
      name: "zero and non-finite estimatedCostUsd never print $0.00",
      iterations: [
        { usage: { estimatedCostUsd: 0 } },
        { usage: { estimatedCostUsd: -0.01 } },
        { usage: { estimatedCostUsd: Number.NaN } },
        { usage: { estimatedCostUsd: Number.POSITIVE_INFINITY } },
      ],
      expected: "Cost: not priced",
    },
    {
      name: "incomplete iteration walk marks denominator with +",
      iterations: [priced(0.02), priced(0.02)],
      complete: false,
      expected: "Estimated cost: $0.04 (2 of 2+ iterations priced)",
    },
  ];

  for (const testCase of parityCases) {
    it(`formats ${testCase.name} identically in SDK and actions/evals`, () => {
      const sdkLine = formatEvalRunCostLine(testCase.iterations, {
        complete: testCase.complete,
      });
      const actionLine = actionFormatEvalRunCostLine(testCase.iterations, {
        complete: testCase.complete,
      });
      expect(sdkLine).toBe(testCase.expected);
      expect(actionLine).toBe(testCase.expected);
      expect(sdkLine).not.toMatch(/\$0\.00(?:00)?\b/);
      expect(actionLine).not.toMatch(/\$0\.00(?:00)?\b/);
    });
  }

  it("formatEvalCostUsd returns undefined for zero, negative, and non-finite values", () => {
    expect(formatEvalCostUsd(0)).toBeUndefined();
    expect(formatEvalCostUsd(-1)).toBeUndefined();
    expect(formatEvalCostUsd(Number.NaN)).toBeUndefined();
    expect(formatEvalCostUsd(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(formatEvalCostUsd(0.00001)).toBe("<$0.0001");
    expect(formatEvalCostUsd(0.0042)).toBe("$0.0042");
    expect(formatEvalCostUsd(0.06)).toBe("$0.06");
  });

  it("summarizeEvalRunCost accepts summary directly in formatEvalRunCostLine", () => {
    const summary = summarizeEvalRunCost([priced(0.06)]);
    expect(formatEvalRunCostLine(summary)).toBe("Estimated cost: $0.06");
  });
});

describe("SDK formatRunSummaryTable cost line", () => {
  function makeRunResult(provider?: string) {
    const prompt = PromptResult.from({
      prompt: "List widgets",
      messages: [],
      text: "ok",
      toolCalls: [],
      usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
      latency: { e2eMs: 250, llmMs: 200, mcpMs: 50 },
      provider,
      model: provider === "mcpjam" ? "mcpjam/gpt-4o-mini" : "gpt-4o-mini",
    });
    return {
      iterations: 1,
      successes: 1,
      failures: 0,
      results: [true],
      iterationDetails: [
        {
          passed: true,
          status: "completed" as const,
          latencies: [{ e2eMs: 250, llmMs: 200, mcpMs: 50 }],
          tokens: { total: 120, input: 100, output: 20 },
          prompts: [prompt],
        },
      ],
      tokenUsage: {
        total: 120,
        input: 100,
        output: 20,
        perIteration: [{ total: 120, input: 100, output: 20 }],
      },
      latency: {
        e2e: { min: 250, max: 250, mean: 250, p50: 250, p95: 250, count: 1 },
        llm: { min: 200, max: 200, mean: 200, p50: 200, p95: 200, count: 1 },
        mcp: { min: 50, max: 50, mean: 50, p50: 50, p95: 50, count: 1 },
        perIteration: [],
      },
    };
  }

  it("shows own-key wording when provider !== mcpjam", () => {
    const output = formatRunSummaryTable(makeRunResult("openai"));
    expect(output).toContain("Cost: not priced (you used your own model key)");
    expect(output).not.toContain("$0.00");
  });

  it("shows unavailable when provider === mcpjam", () => {
    const output = formatRunSummaryTable(makeRunResult("mcpjam"));
    expect(output).toContain("Cost: unavailable");
    expect(output).not.toContain("$0.00");
  });

  it("shows not priced when provider is omitted", () => {
    const output = formatRunSummaryTable(makeRunResult(undefined));
    expect(output).toContain("Cost: not priced");
    expect(output).not.toContain("you used your own model key");
    expect(output).not.toContain("$0.00");
  });
});

describe("local mcpjam test formatLocalEvalRunSummary cost line", () => {
  function makeLocalReport(rail: "byok" | "mcpjam") {
    const model =
      rail === "mcpjam" ? "mcpjam/gpt-4o-mini" : "openai/gpt-4o-mini";
    return buildLocalEvalRunReport({
      execution: {
        mode: "local",
        engine: "emulated",
        host: { templateId: null },
        sdkVersion: "0.0.0-test",
        evaluatorVersion: "2",
        declaredHosts: [],
        declaredEnvironment: null,
        servers: [{ name: "srv", source: "stdio", transport: "stdio" }],
        settings: {
          concurrency: 1,
          iterationTimeoutMs: 30_000,
          maxSteps: 5,
          setupTimeoutMs: 10_000,
          systemPrompt: "default",
          temperature: null,
        },
      },
      verdict: "passed",
      decision: null,
      termination: "completed",
      complete: true,
      population: {
        unit: "case",
        cases: 1,
        configuredIterations: 1,
        executedIterations: 1,
        notStartedIterations: 0,
      },
      issues: [],
      suite: {
        id: "demo-suite",
        name: "Demo suite",
        schemaVersion: "1",
        sourceHash: "a".repeat(64),
      },
      selection: {
        requested: null,
        selected: ["c1"],
        skipped: [],
      },
      cases: [
        {
          caseId: "c1",
          title: "List tools",
          isNegativeTest: false,
          declaredModel: model,
          effectiveModel: model,
          rail,
          provider: rail === "mcpjam" ? "mcpjam" : "openai",
          configuredIterations: 1,
          passThreshold: 1,
          evaluationConfigHash: "h1",
          scorerIds: ["platform:toolMatch"],
          judge: {
            configured: false,
            effective: { enabled: false, autoRun: false, role: "advisory" },
            run: false,
            skipReason: "disabled",
          },
          state: "completed",
          iterations: [
            {
              iterationNumber: 1,
              status: "completed",
              taskVerdict: "passed",
              toolCalls: [],
              policyBlocks: [],
              scores: [],
              durationMs: 250,
              tokens: { input: 100, output: 20, total: 120 },
            },
          ],
        },
      ],
      toolPolicy: {
        declared: null,
        snapshot: null,
        blocks: [],
      },
      warnings: [],
      declaredReportingMode: "off",
      durationMs: 1000,
    });
  }

  it("shows own-key wording for rail: byok", () => {
    const output = formatLocalEvalRunSummary(makeLocalReport("byok"));
    expect(output).toContain("  Cost: not priced (you used your own model key)");
    expect(output).not.toContain("$0.00");
  });

  it("shows unavailable for rail: mcpjam", () => {
    const output = formatLocalEvalRunSummary(makeLocalReport("mcpjam"));
    expect(output).toContain("  Cost: unavailable");
    expect(output).not.toContain("$0.00");
  });
});
