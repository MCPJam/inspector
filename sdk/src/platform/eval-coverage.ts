import { z } from "zod";
import type { PlatformOperation } from "./operations.js";
import { resolveProjectOrThrow } from "./operation-support.js";
import { noPermalink } from "./permalinks.js";
import type { PlatformPage } from "./types.js";

const evidence = z.object({
  surface: z.enum(["ui", "api", "mcp"]),
  status: z.enum(["observed", "possibleGap", "unknown"]),
  url: z.string().optional(),
  observedAt: z.number().optional(),
  scope: z.string().optional(),
});

const result = z.object({
  benchmarkId: z.string(),
  benchmarkName: z.string(),
  journeyId: z.string().optional(),
  revisionId: z.string().optional(),
  revision: z.number().optional(),
  environmentId: z.string().optional(),
  environmentName: z.string().optional(),
  status: z.enum(["notPinned", "notRun", "noGrade", "graded", "unknown"]),
  met: z.number(),
  graded: z.number(),
  iterations: z.array(
    z.object({
      runId: z.string(),
      iterationId: z.string(),
      caseId: z.string(),
      passed: z.boolean().optional(),
      observedAt: z.number(),
    })
  ),
});

export const evalCoverageRowSchema = z.object({
  goalId: z.string(),
  projectGoalId: z.string(),
  personaId: z.string(),
  goal: z.string(),
  name: z.string().optional(),
  sources: z
    .array(z.object({ url: z.string(), title: z.string().optional() }))
    .optional(),
  possibleGap: z.boolean().optional(),
  personaName: z.string().optional(),
  ui: z.array(evidence),
  api: z.array(evidence),
  mcp: z.array(evidence),
  journeyIds: z.array(z.string()),
  results: z.array(result),
});

export type ProjectCoverageRow = z.infer<typeof evalCoverageRowSchema>;

export const evalCoverageQuerySchema = z.strictObject({
  benchmarkIds: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .regex(/^[^,]+$/)
    )
    .max(8)
    .refine(
      (ids) => new Set(ids).size === ids.length,
      "Choose distinct Benchmarks."
    )
    .optional(),
  cursor: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

const inputSchema = evalCoverageQuerySchema.extend({
  project: z.string().trim().min(1),
});

export const getEvalCoverageOperation = {
  name: "get_eval_coverage",
  title: "Get goal coverage",
  description:
    "Read UI, API and MCP evidence by goal. Choose up to eight distinct Benchmark IDs to include separate results. Follow nextCursor before inferring absence. A possible gap is not confirmed absence.",
  readOnly: true,
  permalink: noPermalink(
    "no-addressable-resource",
    "A filtered Coverage page has no stable link."
  ),
  inputSchema,
  async execute({ project: selector, ...query }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    const page = await context.client.getEvalCoverage(
      { projectId: project.id, ...query },
      { signal: context.signal }
    );
    // Text-only MCP hosts see a clipped prefix of large pages.
    return page.nextCursor === undefined
      ? page
      : { nextCursor: page.nextCursor, ...page };
  },
} satisfies PlatformOperation<
  z.infer<typeof inputSchema>,
  PlatformPage<ProjectCoverageRow>
>;
