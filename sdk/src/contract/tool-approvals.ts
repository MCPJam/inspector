import { z } from "zod";

/**
 * What an eval decides when the model calls a tool that needs approval
 * (`testCase.toolApprovals`). The approval counterpart of `inputAnswers`: a
 * list of rules, the first whose fields all fit the call and whose `times`
 * isn't used up decides it, and a call no rule fits is denied and marked as
 * leaving the recording. So "approve twice, then deny once" is two rules.
 *
 * Pure, so the SDK, the Inspector runner and the backend's hand-mirrored
 * validator agree on one rule (`convex/lib/toolApprovals.ts`).
 */

export const MAX_TOOL_APPROVALS = 20;
export const MAX_TOOL_APPROVAL_TIMES = 100;
export const MAX_TOOL_APPROVAL_ARGUMENTS_CHARS = 4000;

export const toolApprovalSchema = z
  .object({
    /** The server's name, as the suite names it. Exact. Left out, any server. */
    server: z.string().min(1).max(200).optional(),
    /** The tool the model called. Exact. */
    tool: z.string().min(1).max(256),
    /** Arguments the call must include, compared as a partial deep match. */
    arguments: z.record(z.string(), z.unknown()).optional(),
    action: z.enum(["approve", "deny"]),
    /**
     * How many calls this rule decides in one iteration. A recording sets an
     * approve rule to the calls it let run, approved or run before Tool
     * Approval was on, and a deny rule to the denials made; a call past it is
     * denied and marked.
     * Left out, the rule decides every call that fits.
     */
    times: z.number().int().min(1).max(MAX_TOOL_APPROVAL_TIMES).optional(),
  })
  .strict()
  .superRefine((rule, ctx) => {
    if (
      rule.arguments !== undefined &&
      JSON.stringify(rule.arguments).length > MAX_TOOL_APPROVAL_ARGUMENTS_CHARS
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["arguments"],
        message: `A rule's arguments may be ${MAX_TOOL_APPROVAL_ARGUMENTS_CHARS} characters at most. Keep the values that tell calls apart.`,
      });
    }
  });
export type ToolApproval = z.infer<typeof toolApprovalSchema>;

export const toolApprovalsSchema = z
  .array(toolApprovalSchema)
  .max(MAX_TOOL_APPROVALS);

/** A tool call that needs a decision, as far as the runner knows it. */
export interface ToolApprovalCall {
  server?: string;
  tool: string;
  arguments: unknown;
}

export type ToolApprovalDecision =
  | { action: "approve" | "deny"; index: number }
  | { action: "deny"; reason: "no-rule" | "over-cap"; index?: number };

/**
 * True when every key of `expected` is in `actual` with a matching value:
 * objects compare their listed keys only, arrays and scalars exactly.
 */
export function partialArgumentsMatch(
  expected: unknown,
  actual: unknown
): boolean {
  if (expected === null || typeof expected !== "object") {
    return Object.is(expected, actual);
  }
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((item, index) =>
        partialArgumentsMatch(item, actual[index])
      )
    );
  }
  if (actual === null || typeof actual !== "object" || Array.isArray(actual)) {
    return false;
  }
  return Object.entries(expected).every(
    ([key, value]) =>
      Object.prototype.hasOwnProperty.call(actual, key) &&
      partialArgumentsMatch(value, (actual as Record<string, unknown>)[key])
  );
}

/**
 * One iteration's approval state: decides each call against the rules and
 * counts what each rule has decided, so `times` caps it.
 */
export function createToolApprovalLedger(
  rules: readonly ToolApproval[] | undefined
) {
  const used = new Map<number, number>();
  return {
    decide(call: ToolApprovalCall): ToolApprovalDecision {
      let firstFit: number | undefined;
      for (const [index, rule] of (rules ?? []).entries()) {
        const fits =
          rule.tool === call.tool &&
          (rule.server === undefined || rule.server === call.server) &&
          (rule.arguments === undefined ||
            partialArgumentsMatch(rule.arguments, call.arguments));
        if (!fits) continue;
        firstFit ??= index;
        const count = used.get(index) ?? 0;
        // A used-up rule passes the call on, so an approve rule and a deny
        // rule for one tool replay both decisions the person made.
        if (rule.times !== undefined && count >= rule.times) continue;
        used.set(index, count + 1);
        return { action: rule.action, index };
      }
      return firstFit === undefined
        ? { action: "deny", reason: "no-rule" }
        : { action: "deny", reason: "over-cap", index: firstFit };
    },
  };
}
