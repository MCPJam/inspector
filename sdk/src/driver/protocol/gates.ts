import { z } from "zod";

import type { GatePolicy } from "../../gates.js";
import { handleRef, type Expect, type KeysCovered } from "./common.js";

/** A single-run gate policy, as `@mcpjam/vitest` takes it. */
export const gatePolicy = z
  .object({
    selectionScope: z.enum(["full", "selected"]).optional(),
    minimumPassRate: z.number().min(0).max(1).optional(),
    maximumTotalTokens: z.number().min(0).optional(),
    maximumP95LatencyMs: z.number().min(0).optional(),
    noGatingScoreErrors: z.boolean().optional(),
    minimumScorerPassRate: z.record(z.string(), z.number()).optional(),
    minimumMeanScore: z.record(z.string(), z.number()).optional(),
    maximumCostUsd: z.number().min(0).optional(),
  })
  .strict()
  .meta({ id: "GatePolicy" });

/**
 * Not carried: the comparative gates need a baseline run, and a local
 * suite run has none; the engine refuses them on a single run anyway.
 */
type _GatePolicyKeys = Expect<
  KeysCovered<
    z.infer<typeof gatePolicy>,
    GatePolicy,
    | "noDeterministicRegressions"
    | "maximumP95LatencyIncreaseMs"
    | "maximumCostIncreasePercent"
    | "passRateRegression"
  >
>;

const gate = {
  params: z.object({ self: handleRef, policy: gatePolicy }).strict(),
  result: z.unknown(),
};

/**
 * The pytest plugin's gate item. A leading underscore marks a member the
 * Python package uses itself; the generator keeps it private.
 */
export const gateMethods = {
  /** Gates the suite's last run; answers `{ report, text }`. */
  "EvalSuite._gate": gate,
  /** Gates the test's last run; answers `{ report, text }`. */
  "EvalTest._gate": gate,
} as const;

/** Compile-time drift checks; see `KeysCovered`. */
export type GateDriftChecks = [_GatePolicyKeys];
