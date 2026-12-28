import { z } from "zod";
import { isMcpjamDeploymentError } from "./deployment/address.js";
import { SdkError } from "./errors.js";
import {
  reportingRequest,
  ReportingHttpError,
  ReportingProtocolError,
  isTemporaryReportingRateLimit,
  shouldRetryEvalRequest,
} from "./eval-reporting-transport.js";
import type { EvalRunContext } from "./eval-run-start.js";

export class EvalBillingError extends SdkError {
  constructor(message: string, code: string, cause?: unknown) {
    super(message, code, { cause });
    this.name = "EvalBillingError";
  }
}

export class EvalPaymentError extends EvalBillingError {
  private readonly paymentMessage = this.message;

  withProgress(completed: number, planned: number): this {
    this.message = `${this.paymentMessage} Iteration payment stopped the run after ${completed} of ${planned} iterations completed.`;
    return this;
  }
}
const receiptSchema = z.object({
  ok: z.literal(true),
  runStartId: z.string().uuid(),
  iterationKey: z.string().uuid(),
  paymentId: z.string().min(1),
  billableSteps: z.number().int().positive().safe(),
});
export async function payEvalIteration(
  context: EvalRunContext,
  request: { iterationKey: string; caseId: string; billableSteps: number },
  signal?: AbortSignal
): Promise<string> {
  const { connection } = context;
  const body = { runStartId: context.runStartId, ...request };
  const deadlineAt = Date.now() + 10_000;
  try {
    return await reportingRequest(
      {
        timeoutMs: 3000,
        retryTimeoutMs: 6000,
        operationTimeoutMs: 10_000,
        enforceElapsedDeadline: true,
        deadlineAt,
        retryDelaysMs: [100, 300],
        maxResponseBytes: 16_384,
        signal,
      },
      `${connection.baseUrl}/api/v1/projects/${encodeURIComponent(context.projectId)}/eval-ingest/pay-iteration`,
      { method: "POST", body: JSON.stringify(body) },
      (value) => {
        const receipt = receiptSchema.parse(value);
        if (
          receipt.runStartId !== context.runStartId ||
          receipt.iterationKey !== request.iterationKey ||
          receipt.billableSteps !== request.billableSteps
        ) {
          throw new EvalPaymentError(
            "MCPJam returned a different iteration payment. Start a new eval run.",
            "INVALID_PAYMENT_RESPONSE"
          );
        }
        return receipt.paymentId;
      },
      (error) => shouldRetryEvalRequest(error, deadlineAt),
      undefined,
      async () => {
        const headers = new Headers(connection.auth.headers);
        headers.set("Content-Type", "application/json");
        headers.set(
          "Authorization",
          `Bearer ${await connection.auth.getAuth()}`
        );
        return { headers };
      }
    );
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (error instanceof EvalBillingError) throw error;
    if (isMcpjamDeploymentError(error)) throw error;
    if (error instanceof ReportingHttpError && error.status < 500) {
      const details = error.body.details;
      const reason =
        details &&
        typeof details === "object" &&
        "reason" in details &&
        typeof details.reason === "string"
          ? details.reason
          : typeof error.body.code === "string"
            ? error.body.code
            : "PLATFORM_FEE_REQUIRED";
      const fallback = isTemporaryReportingRateLimit(error)
        ? "MCPJam is receiving too many iteration payment requests. Wait a moment and run the eval again."
        : "MCPJam refused this iteration payment. Check your credits and organization limits.";
      throw new EvalPaymentError(
        typeof error.body.message === "string"
          ? error.body.message
          : fallback,
        reason,
        error
      );
    }
    const invalid =
      error instanceof ReportingProtocolError || error instanceof z.ZodError;
    throw new EvalPaymentError(
      invalid
        ? "MCPJam returned an invalid iteration payment response. Start a new eval run."
        : "Platform billing is unavailable. Check your connection and try again shortly.",
      "PLATFORM_FEE_UNAVAILABLE",
      error
    );
  }
}

export function validateBillableSteps(value = 1): void {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new EvalBillingError(
      "Set billableSteps to a positive whole number.",
      "INVALID_BILLABLE_STEPS"
    );
}

export function billingAttemptError(
  error: unknown,
  budget?: { assertWithinBudget(): void }
) {
  try {
    budget?.assertWithinBudget();
  } catch (violation) {
    return violation;
  }
  return error;
}
