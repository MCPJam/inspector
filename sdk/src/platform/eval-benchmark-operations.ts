import { z } from "zod";
import {
  planEvalBenchmarkSchema,
  runEvalBenchmarkSchema,
  pinEvalBenchmarkJourneySchema,
} from "./eval-benchmarks.js";
import { resolveProjectOrThrow } from "./operation-support.js";
import type { PlatformOperation } from "./operations.js";
import type { PlatformApiClient } from "./client.js";
import { noPermalink } from "./permalinks.js";

const project = z.string().trim().min(1);
const permalink = noPermalink(
  "no-addressable-resource",
  "Open the Benchmark from Evals Preview."
);

const planInput = planEvalBenchmarkSchema.extend({ project });
export const planEvalBenchmarkOperation = {
  name: "plan_eval_benchmark",
  title: "Plan a Benchmark",
  description:
    "Review cases, pins, environments, grading, estimates and exclusions before spending. Omit caseIds and environmentIds for all. New eligible Journeys discover server skills automatically. Use excludedSkillUris for exclusions. To resume, pass the saved skillScope unchanged or set discoverSkills to false for a plan without skills.",
  readOnly: true,
  permalink,
  inputSchema: planInput,
  async execute({ project: selector, ...body }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    return context.client.planEvalBenchmark(
      { projectId: project.id, body },
      { signal: context.signal }
    );
  },
} satisfies PlatformOperation<
  z.infer<typeof planInput>,
  Awaited<ReturnType<PlatformApiClient["planEvalBenchmark"]>>
>;

const runInput = runEvalBenchmarkSchema.extend({ project });
export const runEvalBenchmarkOperation = {
  name: "run_eval_benchmark",
  title: "Run a reviewed Benchmark",
  description:
    "Use the reviewed hashes, pins, skillScope if present and approved allowance. Only approve narrowing with explicit user permission. Repeat with the same requestKey until complete. Read each result with get_eval_run.",
  readOnly: false,
  risk: "spend",
  permalink,
  inputSchema: runInput,
  async execute({ project: selector, ...body }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    return context.client.runEvalBenchmark(
      { projectId: project.id, body },
      { signal: context.signal }
    );
  },
} satisfies PlatformOperation<
  z.infer<typeof runInput>,
  Awaited<ReturnType<PlatformApiClient["runEvalBenchmark"]>>
>;

const pinInput = pinEvalBenchmarkJourneySchema.extend({ project });
export const pinEvalBenchmarkJourneyOperation = {
  name: "pin_eval_benchmark_journey",
  title: "Pin a Journey to a Benchmark",
  description:
    "After confirmation, add the revision atomically or pass the existing target and previous revision to update it.",
  readOnly: false,
  risk: "none",
  permalink,
  inputSchema: pinInput,
  async execute({ project: selector, ...body }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    return context.client.pinEvalBenchmarkJourney(
      { projectId: project.id, body },
      { signal: context.signal }
    );
  },
} satisfies PlatformOperation<
  z.infer<typeof pinInput>,
  Awaited<ReturnType<PlatformApiClient["pinEvalBenchmarkJourney"]>>
>;
