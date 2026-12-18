import {
  verifyPreview,
  type TargetManager,
} from "../../routes/v1/climb-target.js";
import { canonicalDigest } from "@mcpjam/sdk/contract";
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
  | "verification"
  | "approveNarrowing"
> & {
  request: PlanEvalBenchmarkBody & { projectId: string };
};
export type BenchmarkLaunch = {
  fixture?: import("./journey-provider.js").HostedFixture;
  review: BenchmarkReview;
  cellIndex: number;
  subject: string;
  preview?: NonNullable<PlanEvalBenchmarkBody["approvedPreview"]>["control"];
  verifyCompletion?: () => Promise<void>;
  mock?: { mockServerId: string; mockVersion: number };
  binding: import("../mock/registry.js").MockRunBinding;
  admissionClient: ConvexHttpClient;
};
export function signBenchmark(
  { review, cellIndex, subject }: BenchmarkLaunch,
  discovery?: { toolSnapshot: unknown; toolSnapshotDebug: unknown },
) {
  const discoveryHash = discovery && canonicalDigest(discovery);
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
    ...(review.verification ? ["verification"] : []),
    !!review.approveNarrowing,
    cellIndex,
    expiresAt,
    ...(discoveryHash ? [discoveryHash] : []),
  ]);
  return {
    review,
    cellIndex,
    expiresAt,
    ...(discoveryHash && { discoveryHash }),
    signature: createHmac("sha256", secret).update(payload).digest("hex"),
  };
}

export async function verifyBenchmarkPreview(
  benchmark: BenchmarkLaunch | undefined,
  manager: TargetManager,
  open: () => Promise<{
    manager: TargetManager & { disconnectAllServers(): Promise<unknown> };
  }>,
) {
  if (benchmark?.preview) {
    const preview = benchmark.preview;
    await verifyPreview(preview, manager);
    benchmark.verifyCompletion = async () => {
      const fresh = await open();
      try {
        await verifyPreview(preview, fresh.manager);
      } finally {
        await fresh.manager.disconnectAllServers();
      }
    };
  }
}
