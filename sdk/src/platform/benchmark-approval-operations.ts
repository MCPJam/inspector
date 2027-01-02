import { z } from "zod";
import { planEvalBenchmarkSchema } from "./eval-benchmarks.js";
import {
  PROJECT_SELECTOR_DESCRIPTION,
  resolveProjectOrThrow,
} from "./operation-support.js";
import {
  type PlatformResourceRef,
  derivePermalinks,
  isPlatformResourceType,
} from "./permalinks.js";
import type { PlatformOperation } from "./operations.js";
import type {
  BenchmarkApproval,
  BenchmarkApprovalRef,
} from "./review-client.js";

const id = z.string().trim().min(1);
const project = id.describe(PROJECT_SELECTOR_DESCRIPTION);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const approvalMockPin = z.strictObject({
  kind: z.literal("mock"),
  serverId: id,
  mockVersion: z.number().int().positive(),
});
const approvalPin = z.strictObject({
  kind: z.literal("preview"),
  serverId: id,
  buildId: id,
  catalogHash: digest,
});
const request = z
  .strictObject({
    skillScope: planEvalBenchmarkSchema.shape.skillScope,
    limitMicros: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .optional(),
    verificationOf: id.optional(),
    approvedMock: z
      .strictObject({
        climbId: id,
        control: approvalMockPin,
        candidate: approvalMockPin,
      })
      .optional(),
    approvedPreview: z
      .strictObject({
        climbId: id,
        control: approvalPin,
        candidate: approvalPin,
        readOnly: z.literal(true),
      })
      .optional(),
    project,
    suiteId: id,
    caseIds: z.array(id).min(1).max(64).optional(),
    environmentIds: z.array(id).min(1).max(64).optional(),
    repetitions: z.number().int().min(1).max(64),
    planHash: digest,
    inputHash: digest,
  })
  .refine(
    (plan) =>
      plan.limitMicros === undefined ||
      !(plan.approvedMock || plan.approvedPreview || plan.verificationOf),
    {
      message: "Set the spending limit only on the original Benchmark request.",
      path: ["limitMicros"],
    }
  );
const reference = z.strictObject({ project, requestId: id });
function approvalLink({
  projectId,
  requestId,
}: BenchmarkApprovalRef): PlatformResourceRef[] {
  const type = "preview_approval";
  return isPlatformResourceType(type)
    ? [{ type, projectId, id: requestId }]
    : [];
}
export const requestBenchmarkApprovalOperation: PlatformOperation<
  z.infer<typeof request>,
  BenchmarkApprovalRef & { nextAction: "check_member_decision" }
> = {
  name: "request_benchmark_approval",
  title: "Request Benchmark approval",
  description:
    "Send the exact selection, skillScope if present, and hashes from the reviewed Benchmark plan. Only on the initial request, set limitMicros to the requested cumulative ceiling in millionths of a US dollar. Experiment and verification requests reuse the remaining balance. Save the request ID and check its status. This does not approve, launch or spend.",
  inputSchema: request,
  readOnly: false,
  risk: "none",
  permalink: derivePermalinks(approvalLink),
  async execute({ project, ...plan }, context) {
    const resolved = await resolveProjectOrThrow(context, project);
    const ref = await context.client.requestBenchmarkApproval(
      { ...plan, projectId: resolved.project.id },
      { signal: context.signal }
    );
    return { ...ref, nextAction: "check_member_decision" };
  },
};
export const getBenchmarkApprovalOperation: PlatformOperation<
  z.infer<typeof reference>,
  BenchmarkApproval & {
    nextAction: "await_member_decision" | "wait" | "check_plan" | "stop";
  }
> = {
  name: "get_benchmark_approval",
  title: "Check Benchmark approval",
  description:
    "Check the saved request after a restart. Wait for a member while pending. While running, keep the original payload and request key. Wait and recheck this request without planning or launching. When active, pass project and the fields of selection to plan_eval_benchmark. When active, stop if selection is missing or planHash, inputHash or pins differ. Never substitute a different plan or retry a declined request.",
  inputSchema: reference,
  readOnly: true,
  permalink: derivePermalinks(approvalLink),
  async execute({ project, requestId }, context) {
    const resolved = await resolveProjectOrThrow(context, project);
    const result = await context.client.getBenchmarkApproval(
      { projectId: resolved.project.id, requestId },
      { signal: context.signal }
    );
    if (result.status === "running") return { ...result, nextAction: "wait" };
    return {
      ...result,
      nextAction:
        result.status === "pending"
          ? "await_member_decision"
          : result.status === "active" &&
              result.allowanceId &&
              result.selection &&
              result.pins
            ? "check_plan"
            : "stop",
    };
  },
};
