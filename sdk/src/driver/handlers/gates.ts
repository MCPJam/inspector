import type { EvalSuite } from "../../EvalSuite.js";
import type { EvalTest } from "../../EvalTest.js";
import {
  evaluateGates,
  formatGateReport,
  gateInputFromRunResult,
  gateInputFromSuiteResult,
  type GateReport,
} from "../../gates.js";
import type { MethodHandlers } from "../context.js";
import type { gateMethods } from "../protocol/gates.js";

const answer = (report: GateReport) => ({
  report,
  text: formatGateReport(report),
});

export const gateHandlers: MethodHandlers<keyof typeof gateMethods> = {
  async "EvalSuite._gate"({ self, policy }, ctx) {
    const run = ctx.get<EvalSuite>(self, "EvalSuite").getResults();
    if (!run)
      throw new Error("The eval suite didn't run, so it can't be gated.");
    return answer(evaluateGates(gateInputFromSuiteResult(run), policy));
  },
  async "EvalTest._gate"({ self, policy }, ctx) {
    const run = ctx.get<EvalTest>(self, "EvalTest").getResults();
    if (!run) throw new Error("The eval didn't run, so it can't be gated.");
    return answer(evaluateGates(gateInputFromRunResult(run), policy));
  },
};
