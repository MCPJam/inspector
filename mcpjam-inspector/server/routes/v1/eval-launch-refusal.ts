import { JOURNEY_TARGET_GUIDANCE } from "@/shared/journey-target-guidance";
import { ErrorCode } from "../web/errors.js";
import type { V1ErrorCode } from "./contract.js";

// Journey launch reasons stay in details. The public error union is shared
// with the Backend and SDK, and the hosted launch keeps its own typed codes.
export const V1_EVAL_LAUNCH_REFUSALS = {
  [ErrorCode.JOURNEY_ACCESS_DENIED]: {
    code: "FORBIDDEN",
    message: "Access to this Journey launch is restricted.",
  },
  [ErrorCode.JOURNEY_STALE_PIN]: {
    code: "CONFLICT",
    message: "Refresh the Benchmark and select the Journey revision again.",
  },
  [ErrorCode.JOURNEY_UNSUPPORTED_LAUNCH]: {
    code: "VALIDATION_ERROR",
    message: "Select one supported environment, one scripted Journey and one iteration.",
  },
  [ErrorCode.JOURNEY_ISOLATION_UNAVAILABLE]: {
    code: "CONFLICT",
    message: JOURNEY_TARGET_GUIDANCE,
  },
  [ErrorCode.JOURNEY_ISOLATION_BUSY]: {
    code: "CONFLICT",
    message: "Wait for the Journey using this target to finish and try again.",
  },
  [ErrorCode.JOURNEY_REQUIRED_JUDGE_UNAVAILABLE]: {
    code: "CONFLICT",
    message: "Set up an available goal judge before starting this Journey.",
  },
  [ErrorCode.IDEMPOTENCY_CONFLICT]: {
    code: "CONFLICT",
    message: "Use a different idempotency key to change the request.",
  },
} satisfies Partial<Record<ErrorCode, { code: V1ErrorCode; message: string }>>;

function isEvalLaunchReason(code: string): code is keyof typeof V1_EVAL_LAUNCH_REFUSALS {
  return Object.hasOwn(V1_EVAL_LAUNCH_REFUSALS, code);
}

export function v1EvalLaunchRefusal(reason: string | undefined) {
  if (reason && isEvalLaunchReason(reason)) {
    return { ...V1_EVAL_LAUNCH_REFUSALS[reason], details: { reason } };
  }
}
