import { createHmac } from "node:crypto";
import type { ConvexHttpClient } from "convex/browser";
import type {
  PlanEvalBenchmarkBody,
  RunEvalBenchmarkBody,
} from "@mcpjam/sdk/platform";
import { getServiceCredential } from "../service-credential.js";
import { unsupportedJourneyLaunch } from "./scripted-journey-launch.js";

export type BenchmarkReview = Pick<
  RunEvalBenchmarkBody,
  | "planHash"
  | "inputHash"
  | "requestKey"
  | "allowanceId"
  | "pins"
  | "approveNarrowing"
> & {
  request: PlanEvalBenchmarkBody & { projectId: string };
};
export type BenchmarkLaunch = {
  review: BenchmarkReview;
  cellIndex: number;
  subject: string;
  mock?: { mockServerId: string; mockVersion: number };
  binding: import("../mock/registry.js").MockRunBinding;
  admissionClient: ConvexHttpClient;
};
export function signBenchmark({ review, cellIndex, subject }: BenchmarkLaunch) {
  const secret = getServiceCredential();
  if (!secret) throw unsupportedJourneyLaunch();
  const expiresAt = Date.now() + 30000;
  const payload = JSON.stringify([
    "mcpjam-benchmark-v1",
    subject,
    review.planHash,
    review.inputHash,
    review.requestKey,
    review.allowanceId,
    !!review.approveNarrowing,
    cellIndex,
    expiresAt,
  ]);
  return {
    review,
    cellIndex,
    expiresAt,
    signature: createHmac("sha256", secret).update(payload).digest("hex"),
  };
}
