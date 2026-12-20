import { verifyPreview } from "../../routes/v1/climb-target.js";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";
import { canonicalDigest } from "@mcpjam/sdk/contract";
import { createHmac } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { MCPClientManager, MCPServerConfig } from "@mcpjam/sdk";
import {
  connectBenchmarkSkillTarget,
  type BenchmarkSkillScope,
} from "./benchmark-skill-scope.js";
import { observeBenchmarkSkillScope } from "./preview-skill-turn.js";
import { checkSkillRunner } from "./experiment-skill-evidence.js";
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
  request: PlanEvalBenchmarkBody & {
    projectId: string;
    skillScope?: BenchmarkSkillScope;
  };
};
export type BenchmarkLaunch = {
  review: BenchmarkReview;
  cellIndex: number;
  subject: string;
  preview?: NonNullable<PlanEvalBenchmarkBody["approvedPreview"]>["control"];
  verifyCompletion?: () => Promise<void>;
  authorizeDiscovery?: () => Promise<void>;
  skillEndpointDigest?: string;
  mock?: { mockServerId: string; mockVersion: number };
  binding: import("../mock/registry.js").MockRunBinding;
  admissionClient: ConvexHttpClient;
};

export function journeySkillBinding(benchmark: BenchmarkLaunch) {
  const serverId = benchmark.review.request.skillScope?.serverId;
  if (
    serverId &&
    benchmark.mock?.mockServerId === serverId &&
    !benchmark.preview
  )
    return { mockVersion: benchmark.mock.mockVersion };
  if (
    serverId &&
    benchmark.preview?.serverId === serverId &&
    !benchmark.mock &&
    benchmark.skillEndpointDigest
  )
    return { endpointDigest: benchmark.skillEndpointDigest };
  throw unsupportedJourneyLaunch();
}

export async function observeJourneySkills(
  benchmark: BenchmarkLaunch,
  manager: MCPClientManager,
  environmentId: string | undefined,
  host: unknown,
) {
  const approved = benchmark.review.request.skillScope;
  const serverId = benchmark.mock?.mockServerId ?? benchmark.preview?.serverId;
  const authorize = benchmark.authorizeDiscovery;
  if (
    !approved ||
    !serverId ||
    serverId !== approved.serverId ||
    !environmentId ||
    environmentId !== approved.environmentId ||
    !authorize
  )
    throw unsupportedJourneyLaunch();
  checkSkillRunner(host);
  const observed = await observeBenchmarkSkillScope({
    target: {
      serverId,
      serverName: serverId,
      excludedUris: approved.excludedUris,
    },
    manager,
    access: {
      environmentId,
      authorize,
      target: journeySkillBinding(benchmark),
    },
  });
  if (!isDeepStrictEqual(observed, approved)) {
    throw new WebRouteError(
      409,
      ErrorCode.CONFLICT,
      "The server skills changed after approval. Request a new Benchmark plan.",
    );
  }
  return observed;
}

export function signBenchmark(
  { review, cellIndex, subject }: BenchmarkLaunch,
  discovery?: {
    toolSnapshot: unknown;
    toolSnapshotDebug: unknown;
    skillScope?: BenchmarkSkillScope;
  },
) {
  if (
    discovery &&
    !isDeepStrictEqual(discovery.skillScope, review.request.skillScope)
  )
    throw unsupportedJourneyLaunch();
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

type PreviewConnection = {
  manager: MCPClientManager;
  authorizedServerConfigs?: Record<string, MCPServerConfig>;
};

export async function verifyBenchmarkPreview(
  benchmark: BenchmarkLaunch | undefined,
  initial: PreviewConnection,
  open: () => Promise<PreviewConnection>,
) {
  if (benchmark?.preview) {
    const preview = benchmark.preview;
    const verify = async ({
      manager,
      authorizedServerConfigs,
    }: PreviewConnection) => {
      if (benchmark.review.request.skillScope) {
        await connectBenchmarkSkillTarget(
          manager,
          preview.serverId,
          journeySkillBinding(benchmark),
          authorizedServerConfigs,
        );
      }
      await verifyPreview(preview, manager);
    };
    await verify(initial);
    benchmark.verifyCompletion = async () => {
      const fresh = await open();
      try {
        await verify(fresh);
      } finally {
        await fresh.manager.disconnectAllServers();
      }
    };
  }
}
