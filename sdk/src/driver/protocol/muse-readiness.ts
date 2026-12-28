import { z } from "zod";

import type { DirectoryToolEvidence } from "../../directory-readiness/mcp-dial.js";
import type { MuseClassificationRow } from "../../muse-readiness/classification.js";
import type { GatherMuseReadinessEvidenceOptions } from "../../muse-readiness/gather.js";
import { MUSE_TOOL_CLASSES } from "../../muse-readiness/profile.js";
import type { MuseReadinessInput } from "../../muse-readiness/runner.js";
import { museSubmissionProfileSchema } from "../../muse-readiness/submission-profile.js";
import { MUSE_RUNNER_CAPABILITIES } from "../../muse-readiness/types.js";
import { type Expect, type KeysCovered, type PassesThrough } from "./common.js";

const names = z.array(z.string());
const record = z.record(z.string(), z.unknown());
const headers = z.record(z.string(), z.string());
const toolClass = z.enum(MUSE_TOOL_CLASSES);

/** A tool as `list_tools` returns it; fields the grader doesn't read pass. */
const toolShape = {
  name: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  annotations: record.optional(),
  inputSchema: z.unknown().optional(),
  outputSchema: z.unknown().optional(),
  _meta: record.optional(),
  securitySchemes: z.unknown().optional(),
};
const tool = z.object(toolShape).loose().meta({ id: "DirectoryToolEvidence" });

type _ToolKeys = Expect<
  KeysCovered<typeof toolShape, DirectoryToolEvidence, never>
>;

/**
 * The §5 submission profile. A well-formed one is the engine's own schema, so
 * Python maps its keys; anything else still crosses as it is, because the
 * grader turns a malformed profile's issues into findings.
 */
const submissionProfile = z.union([
  museSubmissionProfileSchema.meta({ id: "MuseSubmissionProfile" }),
  z.unknown(),
]);

const gatherOptions = z
  .object({
    enteredUrl: z.string(),
    /**
     * Dial the server with the driver's `fetch`. A Python function can't be
     * the transport, so this stands for passing `fetchFn: fetch`; without it
     * nothing is dialled, as without `fetchFn`.
     */
    dial: z.boolean().optional(),
    capabilities: z.array(z.enum(MUSE_RUNNER_CAPABILITIES)).optional(),
    /** A listing the caller already holds; supplying it skips the dial. */
    tools: z.array(tool).optional(),
    submissionProfile: submissionProfile.optional(),
    evidenceSources: names.optional(),
    timeoutMs: z.number().int().positive().optional(),
    maxRedirects: z.number().int().nonnegative().optional(),
    /** Sent only on the requests that speak MCP to the endpoint. */
    mcpHeaders: headers.optional(),
    /** Deprecated: read as `mcpHeaders` when that is absent. */
    headers: headers.optional(),
    maxListPages: z.number().int().positive().optional(),
    maxListEntries: z.number().int().positive().optional(),
  })
  .strict()
  .meta({ id: "GatherMuseReadinessEvidenceOptions" });

type _GatherKeys = Expect<
  KeysCovered<
    Omit<z.infer<typeof gatherOptions>, "dial">,
    GatherMuseReadinessEvidenceOptions,
    "fetchFn" | "signal" | "now"
  >
>;
type _GatherPasses = Expect<
  PassesThrough<
    z.infer<typeof gatherOptions>,
    GatherMuseReadinessEvidenceOptions,
    "dial"
  >
>;

/** What `gatherMuseReadinessEvidence` returns and `gradeMuseReadiness` takes. */
const readinessInput = z
  .object({
    enteredUrl: z.string(),
    capabilities: z.array(z.enum(MUSE_RUNNER_CAPABILITIES)),
    startedAt: z.string(),
    evaluatedAt: z.string(),
    durationMs: z.number(),
    endpoint: z
      .object({
        enteredUrl: z.string(),
        redirectChain: z
          .array(
            z
              .object({
                url: z.string(),
                status: z.number(),
                location: z.string().optional(),
              })
              .strict()
          )
          .optional(),
        redirectLimitHit: z.boolean().optional(),
      })
      .strict(),
    tools: z.array(tool).optional(),
    toolListingComplete: z.boolean().optional(),
    toolListingError: z.string().optional(),
    submissionProfile: submissionProfile.optional(),
    evidenceSources: names.optional(),
  })
  .strict()
  .meta({ id: "MuseReadinessInput" });

type _InputKeys = Expect<
  KeysCovered<z.infer<typeof readinessInput>, MuseReadinessInput, never>
>;
type _InputPasses = Expect<
  PassesThrough<z.infer<typeof readinessInput>, MuseReadinessInput>
>;

const classificationRow = z
  .object({
    tool: z.string(),
    suggested: toolClass,
    basis: z.enum(["annotation", "combined-operations", "default"]),
    reasons: names,
    declared: toolClass.optional(),
  })
  .strict()
  .meta({ id: "MuseClassificationRow" });

type _RowKeys = Expect<
  KeysCovered<z.infer<typeof classificationRow>, MuseClassificationRow, never>
>;
type _RowPasses = Expect<
  PassesThrough<z.infer<typeof classificationRow>, MuseClassificationRow>
>;

export type MuseReadinessDriftChecks = [
  _ToolKeys,
  _GatherKeys,
  _GatherPasses,
  _InputKeys,
  _InputPasses,
  _RowKeys,
  _RowPasses,
];

export const museReadinessMethods = {
  "functions.gatherMuseReadinessEvidence": {
    params: z.object({ options: gatherOptions }).strict(),
    result: z.unknown(),
  },
  "functions.gradeMuseReadiness": {
    params: z.object({ input: readinessInput }).strict(),
    result: z.unknown(),
  },
  "functions.buildMuseClassificationSheet": {
    params: z
      .object({
        tools: z.array(tool),
        /** Declared classes by tool name, from the submission profile. */
        declared: z.record(z.string(), toolClass).optional(),
      })
      .strict(),
    result: z.unknown(),
  },
  /** The §5.6 Markdown table. */
  "functions.formatMuseClassificationSheet": {
    params: z.object({ rows: z.array(classificationRow) }).strict(),
    result: z.string(),
  },
  "functions.isMuseReadinessResult": {
    params: z.object({ value: z.unknown() }).strict(),
    result: z.boolean(),
  },
} as const;
