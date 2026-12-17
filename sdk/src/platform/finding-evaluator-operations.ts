import { z } from "zod";
import type { EvalBacktestDraft } from "../contract/eval-backtest.js";
import type { PlatformOperation } from "./operations.js";
import {
  PROJECT_SELECTOR_DESCRIPTION,
  resolveProjectOrThrow,
} from "./operation-support.js";
import { derivePermalinks } from "./permalinks.js";

const id = z.string().trim().min(1);
const input = z.strictObject({
  project: id.optional().describe(PROJECT_SELECTOR_DESCRIPTION),
  suiteId: id,
  runId: id.describe("The accepted finding's source Benchmark run."),
  findingId: id,
  decidedAt: z.number().int().positive().describe("The exact acceptance timestamp from Review."),
  toolName: id.describe("The tool called twice in a row with identical arguments."),
});

export const proposeFindingEvaluatorOperation: PlatformOperation<
  z.infer<typeof input>,
  { projectId: string; suiteId: string; runId: string; draft: EvalBacktestDraft }
> = {
  name: "propose_finding_evaluator",
  title: "Draft a repeated-call check for an accepted finding",
  description:
    "Draft an advisory check from an accepted Benchmark finding with successful back-to-back identical calls. Pass draft to backtest_eval_run. Only a member can save the check or verify a fix in Review.",
  readOnly: true,
  inputSchema: input,
  permalink: derivePermalinks(({ projectId, suiteId, runId }) => [
    { type: "eval_run", id: runId, parent: { type: "eval_suite", id: suiteId }, projectId },
  ]),
  async execute({ project: selector, ...scope }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    const draft = await context.client.proposeFindingEvaluator(
      { projectId: project.id, ...scope },
      { signal: context.signal }
    );
    return { projectId: project.id, suiteId: scope.suiteId, runId: scope.runId, draft };
  },
};
