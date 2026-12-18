import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EvalSuite } from "../src/EvalSuite";
import { EvalTest } from "../src/EvalTest";
import { PromptResult } from "../src/PromptResult";
import type { HostRunner } from "../src/HostRunner";
import {
  applyRunGateExitCode,
  decideRunGate,
  formatEvalRunVerdict,
} from "../src/eval-run-verdict";
import { runVariants } from "../src/eval-execution-variants";

function prompt(toolsCalled: string[]): PromptResult {
  return PromptResult.from({
    prompt: "p",
    messages: [
      { role: "user", content: "p" },
      { role: "assistant", content: "ok" },
    ],
    text: "ok",
    toolCalls: toolsCalled.map((toolName) => ({ toolName, arguments: {} })),
    usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
    latency: { e2eMs: 10, llmMs: 8, mcpMs: 2 },
  });
}

/** An agent that calls `tools` for every prompt. */
function agentCalling(tools: string[], calls = { count: 0 }): HostRunner {
  const create = (): HostRunner => {
    let history: PromptResult[] = [];
    return {
      run: async () => {
        calls.count += 1;
        const result = prompt(tools);
        history.push(result);
        return result;
      },
      resetPromptHistory: () => {
        history = [];
      },
      getPromptHistory: () => [...history],
      withOptions: () => create(),
    } as unknown as HostRunner;
  };
  return create();
}

/** Two tests: `echo` passes, `add` expects a tool the agent never calls. */
function mathSuite(): EvalSuite {
  const suite = new EvalSuite({
    name: "math",
    mcpjam: { enabled: false },
  });
  suite.add(
    new EvalTest({
      id: "c_echo",
      name: "echo",
      test: async (agent) => (await agent.run("Echo")).hasToolCall("echo"),
    })
  );
  suite.add(
    new EvalTest({
      id: "c_add",
      name: "add",
      test: async (agent) => {
        await agent.run("Add 1 and 2");
        return true;
      },
      expectedToolCalls: [{ toolName: "add" }],
    })
  );
  return suite;
}

let log: ReturnType<typeof vi.spyOn>;
const printed = () => log.mock.calls.map((call) => String(call[0])).join("\n");

beforeEach(() => {
  process.exitCode = undefined;
  log = vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  process.exitCode = undefined;
  log.mockRestore();
});

describe("EvalSuite.run with a gate", () => {
  it("returns the result, prints the failed test and sets exit code 1", async () => {
    const result = await mathSuite().run(agentCalling(["echo"]), {
      iterations: 2,
      gate: { minimumPassRate: 0.9 },
    });

    expect(result.aggregate.successes).toBe(2);
    expect(result.gate?.outcome).toBe("failed");
    expect(process.exitCode).toBe(1);
    const output = printed();
    expect(output).toContain(
      "Eval verdict: FAILED — 1 of 2 tests failed (2/4 iterations passed, 50.0%)"
    );
    expect(output).toContain("Gate minimumPassRate: failed");
    expect(output).toContain("(required 90.0%)");
    expect(output).toContain("FAIL add  0/2 passed");
    expect(output).toContain("expected tools: add · used: echo");
    expect(output).toMatch(/iterations 1–2: tool-match — missing add/);
    expect(output).not.toContain("iteration 1:");
    expect(output).toContain("PASS echo  2/2 passed");
  });

  it("leaves the exit code alone when the gate passes", async () => {
    const result = await mathSuite().run(agentCalling(["echo", "add"]), {
      iterations: 2,
      gate: { minimumPassRate: 0.9 },
    });

    expect(result.gate?.outcome).toBe("passed");
    expect(process.exitCode).toBeUndefined();
    expect(printed()).toContain("Eval verdict: PASSED — all 2 tests passed");
  });

  it("never lowers an exit code that is already set, including a string", async () => {
    process.exitCode = "2";
    await mathSuite().run(agentCalling(["echo"]), {
      iterations: 1,
      gate: { minimumPassRate: 0.9 },
    });
    expect(Number(process.exitCode)).toBe(2);
  });

  it.each([
    [{}, "sets no threshold"],
    [{ minimumPassRate: 90 }, "threshold must be a fraction"],
    [{ maximumCostUsd: 1 }, "records no cost"],
    [{ noDeterministicRegressions: true }, "noDeterministicRegressions"],
    [{ minimumScorerPassRate: { "no-such-scorer": 0.5 } }, "no-such-scorer"],
  ])("rejects %j before any iteration runs", async (gate, message) => {
    const calls = { count: 0 };
    await expect(
      mathSuite().run(agentCalling(["echo"], calls), { iterations: 1, gate })
    ).rejects.toThrow(message);
    expect(calls.count).toBe(0);
    expect(process.exitCode).toBeUndefined();
  });
});

describe("EvalSuite.run verdict output", () => {
  it("prints the verdict and a hint when no gate is set, without touching the exit code", async () => {
    const result = await mathSuite().run(agentCalling(["echo"]), {
      iterations: 1,
    });

    expect(result.gate).toBeUndefined();
    expect(process.exitCode).toBeUndefined();
    const output = printed();
    expect(output).toContain("Eval verdict: 1 of 2 tests failed");
    expect(output).toContain(
      "No pass threshold set, so this run cannot fail CI."
    );
  });

  it('prints nothing with summary: "none" but still sets the exit code', async () => {
    await mathSuite().run(agentCalling(["echo"]), {
      iterations: 1,
      summary: "none",
      gate: { minimumPassRate: 0.9 },
    });

    expect(log).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('prints the table, then the verdict, with summary: "table"', async () => {
    await mathSuite().run(agentCalling(["echo"]), {
      iterations: 1,
      summary: "table",
    });

    const output = printed();
    expect(output).toContain("Case | Evaluator");
    expect(output.indexOf("Eval verdict")).toBeGreaterThan(
      output.indexOf("Case | Evaluator")
    );
  });
});

describe("gate decision helpers", () => {
  it("reports a run with no iterations as incomplete and fails the process", () => {
    const report = decideRunGate(
      { iterations: { total: 0, passed: 0 } },
      { minimumPassRate: 0.9 }
    );
    expect(report.outcome).toBe("incomplete");
    applyRunGateExitCode(report);
    expect(process.exitCode).toBe(1);
  });

  it("turns an evaluateGates throw into a usage_error report", () => {
    const report = decideRunGate(
      {
        iterations: { total: 1, passed: 1 },
        selection: { scope: "selected" } as never,
      },
      { minimumPassRate: 0.9 }
    );
    expect(report.outcome).toBe("usage_error");
    expect(report.verdicts[0]?.message).toContain("Incomplete suite selection");
  });

  it("marks cancelled and timed-out iterations as partial, not failed", () => {
    const iteration = (status: "cancelled" | "timed_out") => ({
      passed: false,
      status,
      latencies: [],
      tokens: { total: 0, input: 0, output: 0 },
    });
    const output = formatEvalRunVerdict([
      {
        name: "slow",
        result: {
          iterations: 2,
          successes: 0,
          failures: 2,
          results: [false, false],
          iterationDetails: [iteration("cancelled"), iteration("timed_out")],
        } as never,
      },
    ]);
    expect(output).toContain(
      "Eval verdict: no tests failed (0/2 iterations passed"
    );
    expect(output).toContain("PARTIAL: 1 cancelled, 1 timed out");
    expect(output).toContain("PART slow  0/2 passed, 1 cancelled, 1 timed out");
  });
});

describe("EvalTest.run on its own", () => {
  const addTest = () =>
    new EvalTest({
      id: "c_add_alone",
      name: "add",
      test: async (agent) => {
        await agent.run("Add 1 and 2");
        return true;
      },
      expectedToolCalls: [{ toolName: "add" }],
    });

  it("decides the gate, prints the verdict and sets exit code 1", async () => {
    const result = await addTest().run(agentCalling(["echo"]), {
      iterations: 2,
      mcpjam: { enabled: false },
      gate: { minimumPassRate: 0.5 },
    });

    expect(result.gate?.outcome).toBe("failed");
    expect(process.exitCode).toBe(1);
    const output = printed();
    expect(output).toContain("Eval verdict: FAILED — 1 of 1 test failed");
    expect(output).toContain("expected tools: add · used: echo");
  });

  it("rejects an invalid gate before any iteration runs", async () => {
    const calls = { count: 0 };
    await expect(
      addTest().run(agentCalling(["add"], calls), {
        iterations: 1,
        mcpjam: { enabled: false },
        gate: { minimumPassRate: 2 },
      })
    ).rejects.toThrow("threshold must be a fraction");
    expect(calls.count).toBe(0);
  });

  it("stays silent and ignores the gate when an internal caller owns the verdict", async () => {
    const result = await addTest().run(agentCalling(["echo"]), {
      iterations: 1,
      mcpjam: { enabled: false },
      gate: { minimumPassRate: 1 },
      __callerOwnsVerdict: true,
    });

    expect(result.gate).toBeUndefined();
    expect(process.exitCode).toBeUndefined();
    expect(log).not.toHaveBeenCalled();
  });
});

describe("runVariants", () => {
  it("prints no per-variant verdict and leaves the exit code alone", async () => {
    await runVariants(
      new EvalTest({
        id: "c_variant",
        name: "variant",
        test: async (agent) => (await agent.run("x")).hasToolCall("add"),
      }),
      [{ id: "left", executor: agentCalling(["echo"]), configuration: {} }],
      { iterations: 1, iterationIds: ["it_1"], gate: { minimumPassRate: 1 } }
    );

    expect(log).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });
});
