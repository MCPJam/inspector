import { describeError, type NormalizedError } from "@mcpjam/sdk/browser";
import type { EvalIteration } from "@/components/evals/types";
import { creditRefusalError } from "@/components/billing/credit-refusal";
import {
  describeOrgKeysRefusal,
  envelopeCode,
  runRefusal,
  orgKeysRefusalNextStep,
} from "@/lib/org-keys-refusal";

const NO_PRIVATE_PROVIDER = "policy_no_zdr_endpoint";

/**
 * The iteration's own failure as an error carrying `policy_no_zdr_endpoint`,
 * when MCPJam recorded that code: in the backend's JSON body (`errorDetails`)
 * or as the step code the runner stores in `evalExecutionFailure.reason`. The
 * refusal's sentence never names it, so read alone it describes as unknown.
 * `undefined` for every other failure, which keeps classifying from its text.
 */
export function recordedNoPrivateProviderError(
  text: string,
  iteration: Pick<EvalIteration, "errorDetails" | "metadata">,
): Error | undefined {
  const failure = iteration.metadata?.evalExecutionFailure;
  const reason =
    failure && typeof failure === "object"
      ? (failure as { reason?: unknown }).reason
      : undefined;
  return envelopeCode(iteration.errorDetails) === NO_PRIVATE_PROVIDER ||
    reason === NO_PRIVATE_PROVIDER
    ? Object.assign(new Error(text), { code: NO_PRIVATE_PROVIDER })
    : undefined;
}

/** What the backend stores on every iteration a launch never started. */
const NEVER_STARTED_ERROR = "Failed to prepare eval test attempts.";

/**
 * The reason a launch never started this iteration, when the launch stored a
 * sentence a member can read (`markSetupPendingIterationsFailed` keeps it in
 * `errorDetails`). Other callers store raw causes, which keep the generic card.
 */
export function neverStartedReason(
  iteration: Pick<EvalIteration, "status" | "error" | "errorDetails">,
): string | null {
  if (iteration.status !== "failed" || iteration.error !== NEVER_STARTED_ERROR)
    return null;
  const details = iteration.errorDetails?.trim() ?? "";
  // Not a sentence for a member: JSON, a stack, a request id, an error class,
  // or a leading machine code such as "TOOL_POLICY_UNSUPPORTED: …".
  if (details.length > 400 || /[\n{}[\]]|\[Request ID|\bCONVEX\b|\w+Error:|^[A-Z][A-Z0-9_]{2,}:/.test(details))
    return null;
  return /^[A-Z][^]*[.!?]$/.test(details) ? details : null;
}

/**
 * Whether the launch was refused over credits: the platform fee or the spend
 * budget. The backend's code is in the text MCPJam stored on a case that never
 * started; a completed case's text may be the MCP server's, so it never counts.
 */
export function creditRefusalReason(
  iteration: Pick<
    EvalIteration,
    "status" | "error" | "errorDetails" | "infraError"
  >,
): "fee" | "budget" | null {
  if (iteration.status !== "failed" && iteration.status !== "setup_failed")
    return null;
  const text = [
    iteration.error,
    iteration.errorDetails,
    iteration.infraError?.code,
  ].join("\n");
  if (/\bORGANIZATION_SPEND_BUDGET_REACHED\b/.test(text)) return "budget";
  return /\bPLATFORM_FEE_REQUIRED\b/.test(text) ? "fee" : null;
}

/** Preserve diagnostics without making worker internals the run's headline. */
export function describeEvalIterationError(
  iteration: Pick<
    EvalIteration,
    "status" | "result" | "error" | "errorDetails" | "infraError" | "metadata"
  >,
): NormalizedError | null {
  const timeout =
    iteration.status === "timed_out" ||
    iteration.result === "timed_out" ||
    /worker heartbeat lost/i.test(iteration.error ?? "");
  const setup = iteration.status === "setup_failed";
  const cancelled = iteration.status === "cancelled";
  // The organization's AI key policy refused the run's model (or its own
  // provider did): configuration, not the host or the server. A failed
  // iteration may carry the code only in its diagnostics. A completed one
  // that failed its assertions counts only a code MCPJam recorded in its
  // diagnostics or infra error: its own text may be the MCP server's.
  const readText = setup || iteration.status === "failed";
  const refusal =
    readText || iteration.result === "failed"
      ? runRefusal(
          {
            error: iteration.error,
            errorDetails: iteration.errorDetails,
            infraErrorCode: iteration.infraError?.code,
          },
          readText,
        )
      : undefined;
  if (!timeout && !setup && !cancelled && !iteration.error && !refusal)
    return null;

  const base = describeError(
    recordedNoPrivateProviderError(iteration.error ?? "", iteration) ??
      iteration.error ??
      "",
  );
  let details = iteration.errorDetails;
  if (details) {
    try {
      details = JSON.stringify(JSON.parse(details), null, 2);
    } catch {
      /* Keep non-JSON diagnostics verbatim. */
    }
  }
  const rawMessage = [iteration.error, details].filter(Boolean).join("\n\n");
  if (refusal && !timeout) {
    const described = describeOrgKeysRefusal(refusal.code, "member");
    return {
      ...base,
      slug: "eval/ai_refused",
      title: described.title,
      severity: "warning",
      oneLine: described.body,
      likelyCauses: [],
      nextSteps: [orgKeysRefusalNextStep(described.remediation)],
      rawMessage,
      rawCode: refusal.stated,
    };
  }
  const credits = timeout ? null : creditRefusalReason(iteration);
  if (credits === "fee")
    return creditRefusalError(
      "Not enough credits",
      "This case didn't run because your organization's credits couldn't pay the platform fee. Open the run page for the next step, then run it again.",
      ["Eval runs use MCPJam credits, even with your own API key."],
    );
  if (credits === "budget")
    return creditRefusalError(
      "Spend budget reached",
      "This case didn't run because it would go over your organization's spend budget. Open the run page for the next step, then run it again.",
    );
  const notStarted = timeout ? null : neverStartedReason(iteration);
  if (notStarted)
    return {
      ...base,
      slug: "eval/not_started",
      title: "Run didn't start",
      severity: "error",
      oneLine: notStarted,
      likelyCauses: [],
      nextSteps: [],
      rawMessage,
    };
  if (timeout)
    return {
      ...base,
      slug: "eval/timed_out",
      title: "Run timed out",
      severity: "warning",
      oneLine:
        "The run stopped before it could finish. Retry the run; if it happens again, check the execution limits and server response times.",
      likelyCauses: [
        "The worker stopped responding or the run exceeded its time limit.",
      ],
      nextSteps: [
        "Retry the run.",
        "Check the run's timing and connected servers if it times out again.",
      ],
      rawMessage,
    };
  if (setup)
    return {
      ...base,
      slug: "eval/setup_failed",
      title: "Run setup failed",
      severity: "error",
      oneLine:
        "The execution environment could not start. Check the host's servers and configuration, then retry.",
      likelyCauses: [],
      nextSteps: [
        "Check the host's server connections and environment configuration.",
      ],
      rawMessage,
    };
  if (cancelled)
    return {
      ...base,
      slug: "eval/cancelled",
      title: "Run cancelled",
      severity: "info",
      oneLine: "The run was cancelled before it finished.",
      likelyCauses: [],
      nextSteps: ["Start another run when you are ready."],
      rawMessage,
    };
  return { ...base, rawMessage };
}
