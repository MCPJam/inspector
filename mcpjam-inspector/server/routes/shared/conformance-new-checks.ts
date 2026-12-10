/**
 * How a conformance run route applies `conformance-new-checks`: it resolves
 * the flag for the request, validates the request against the check ids that
 * answer allows, and passes the answer to the run function, which sets the
 * SDK's `__newChecks`. With the flag off, a request that names a check behind
 * it is refused with the error an unknown id gets, and the error never lists
 * the hidden ids.
 */
import {
  visibleMcpAppsCheckIds,
  visibleMcpCheckIds,
  visibleMcpTasksCheckIds,
} from "@mcpjam/sdk";
import type { Context } from "hono";
import { z } from "zod";
import { hiddenCheckKey } from "../../../shared/conformance-new-checks.js";
import { resolveConformanceNewChecks } from "../../utils/conformance-new-checks-rollout.js";
import { conformanceTaskOverridesSchema } from "./conformance-probes.js";

/** Whether `conformance-new-checks` is on for the caller of this request. */
export function requestNewChecks(c: Context): Promise<boolean> {
  return resolveConformanceNewChecks(c.req.header("authorization"));
}

/** The fields of a run request that name checks, for one flag answer. */
function checkFields(newChecks: boolean) {
  return {
    /** Run only these checks, as picked before Run; absent ⇒ all of them. */
    protocolCheckIds: z
      .array(z.enum(visibleMcpCheckIds(newChecks)))
      .min(1)
      .optional(),
    appsCheckIds: z
      .array(z.enum(visibleMcpAppsCheckIds(newChecks)))
      .min(1)
      .optional(),
    tasksCheckIds: z
      .array(z.enum(visibleMcpTasksCheckIds(newChecks)))
      .min(1)
      .optional(),
    tasksCheckOverrides: conformanceTaskOverridesSchema.superRefine(
      (overrides, ctx) => {
        const hidden = hiddenCheckKey(overrides, newChecks);
        if (hidden !== undefined) {
          ctx.addIssue({
            code: "custom",
            message: `Check ${hidden} does not accept a tool override`,
          });
        }
      },
    ),
  };
}

export type ConformanceCheckFields = ReturnType<typeof checkFields>;

/**
 * A run request's schema for each flag answer, built once. The route picks
 * one with the answer it resolved for the request.
 */
export function schemaByNewChecks<Schema>(
  build: (fields: ConformanceCheckFields) => Schema,
): (newChecks: boolean) => Schema {
  const off = build(checkFields(false));
  const on = build(checkFields(true));
  return (newChecks) => (newChecks ? on : off);
}
