import type { PlatformReviewerAttempt } from "@mcpjam/sdk/platform";
import type { Context } from "hono";
import type { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { z } from "zod";
import {
  buildDirectoryHandoff,
  type PublishingPackEvidence,
  type PublishingPackMedia,
  type PublishingPackDraft,
} from "@mcpjam/sdk";
import { handoffInput } from "./directory-submission-handoff.js";
import { readStoredReport } from "./directory-submission-views.js";
import type { PackScope } from "./publishing-pack-store.js";

const outcome = z.enum(["passed", "failed", "unverified"]);
const receipt = z.object({
  engine: z.literal("mcpjam-emulator"),
  reviewerAccountId: z.string().optional(),
  reviewerAttemptId: z.string().optional(),
  evidenceSource: z.literal("emulator-case").optional(),
  redactedResult: z
    .object({
      expectedValueMatched: z.boolean().nullable(),
      toolReturnedError: z.boolean().nullable(),
    })
    .optional(),
  mediaGap: z.string().max(4000).optional(),
  caseId: z.string(),
  toolName: z.string(),
  scope: z.enum(["anonymous", "account", "organization", "unverified"]),
  status: outcome,
  observation: z.string().max(4000),
  media: z
    .array(
      z.object({
        id: z.string(),
        kind: z.enum(["recording", "screenshot"]),
        name: z.string(),
        runId: z.string(),
        caseId: z.string(),
      }),
    )
    .optional(),
});
/** A case can run in the sign-in job or later with the hosted account that job created. */
export function reviewerSignInMethod(
  proof: { reviewerAccountId?: string; reviewerAttemptId?: string },
  attempt: PlatformReviewerAttempt | undefined,
  serverId: string | undefined,
  startedAt: number | undefined,
) {
  if (
    !attempt ||
    attempt.state !== "passed" ||
    !serverId ||
    attempt.serverId !== serverId ||
    !attempt.reviewerAccountId ||
    attempt.reviewerAccountId !== proof.reviewerAccountId
  )
    return undefined;
  const signInAt = attempt.testedAt ?? attempt.humanSignInCompletedAt;
  const fromThisAttempt = proof.reviewerAttemptId
    ? proof.reviewerAttemptId === attempt.id
    : typeof startedAt === "number" &&
      typeof signInAt === "number" &&
      startedAt >= signInAt;
  if (!fromThisAttempt) return undefined;
  if (
    ["sign-in", "connected"].every((name) =>
      attempt.stages.some((s) => s.stage === name && s.status === "passed"),
    )
  )
    return "automatic" as const;
  return attempt.humanSignInCompletedAt
    ? ("human-assisted" as const)
    : undefined;
}
export async function packEvidence(
  c: Context,
  previous: PublishingPackDraft | null,
  latestAttempt?: PlatformReviewerAttempt,
) {
  const input = await handoffInput(c);
  const handoff = buildDirectoryHandoff(input);
  const runId = input.resultsRunId ?? undefined;
  const current =
    runId &&
    input.latestRun?.id === runId &&
    input.latestRun.status === "completed";
  const verdict = handoff.verdict.verdict;
  const fields = [
    ...handoff.missingRequired.map((x) => x.label),
    ...handoff.invalidAnswers.map((x) => x.key),
    ...handoff.unconfirmedDeclarations.map((x) => x.key),
  ];
  const status = !current
    ? "unverified"
    : verdict === "not-ready"
      ? "failed"
      : fields.length || verdict !== "ready"
        ? "unverified"
        : "passed";
  const attempt =
    latestAttempt?.serverId === input.submission.serverId
      ? latestAttempt
      : undefined;
  const earlier = previous?.evidence.reviewer;
  const keepEarlier =
    earlier?.evidenceSource === "emulator-case" &&
    (earlier.scope === "anonymous"
      ? !attempt
      : attempt?.state === "passed" &&
        earlier.reviewerAttemptId === attempt.id);
  const evidence: PublishingPackEvidence = {
    checks: [
      {
        id: "directory.requirements",
        title: "Directory requirements",
        status,
        observation: !current
          ? "The current submission has no completed check."
          : fields.length
            ? `Required fields need attention: ${fields.join(", ")}.`
            : status === "passed"
              ? "Required fields and checks passed for this candidate."
              : `The directory checks are ${verdict}.`,
        nextAction:
          "Complete the listed requirements and run the directory checks on this candidate.",
        runId,
      },
    ],
    media: keepEarlier ? (previous?.evidence.media ?? []) : [],
    caseResults: keepEarlier ? (previous?.evidence.caseResults ?? []) : [],
    ...(keepEarlier && { reviewer: earlier }),
    ...(previous?.evidence.video && { video: previous.evidence.video }),
  };
  if (attempt && attempt.state !== "passed") {
    // The sign-in page can reject supplied credentials, or infrastructure can
    // prevent us reaching it. Only a failed stage establishes a defect.
    const rejection = [...attempt.stages]
      .reverse()
      .find(
        (s) =>
          ["sign-in", "identity", "credentials", "consent"].includes(s.stage) &&
          s.status === "failed",
      );
    evidence.checks.push({
      id: "reviewer.sign-in",
      title: "Reviewer sign-in",
      status: rejection ? "failed" : "unverified",
      observation: rejection
        ? `The reviewer attempt failed at the ${rejection.stage} stage.`
        : `The reviewer attempt is ${attempt.state}. A successful sign-in has not been established.`,
      nextAction: rejection
        ? "Check the disposable account and its project secrets, then retry reviewer sign-in."
        : "Open the reviewer attempt to resume or retry it.",
      runId: rejection?.runId ?? attempt.currentRunId ?? attempt.runIds.at(-1),
    });
  }
  for (const step of input.results) {
    for (const { finding, evidenceStatus } of step.findings) {
      if (
        finding.status === "not-applicable" ||
        finding.status === "informational"
      )
        continue;
      evidence.checks.push({
        id: finding.id,
        title: finding.title,
        runId,
        status:
          evidenceStatus !== "established"
            ? "unverified"
            : finding.status === "violated"
              ? "failed"
              : finding.status === "satisfied"
                ? "passed"
                : "unverified",
        observation: finding.title,
        nextAction:
          finding.remediation || "Rerun this check on the current candidate.",
        required:
          handoff.verdict.failing.includes(finding.id) ||
          handoff.verdict.undetermined.includes(finding.id),
      });
    }
  }
  if (current && runId) {
    const report = await readStoredReport(runId);
    const parsed = receipt.safeParse(report?.publishingRehearsal);
    if (parsed.success) {
      const proof = parsed.data;
      const attempted = proof.evidenceSource === "emulator-case";
      const signIn =
        proof.scope === "anonymous"
          ? undefined
          : reviewerSignInMethod(
              proof,
              attempt,
              input.submission.serverId,
              input.latestRun?.createdAt,
            );
      const verifiedAccess =
        attempted && (proof.scope === "anonymous" || !!signIn);
      if (!verifiedAccess) delete evidence.reviewer;
      if (proof.scope !== "unverified" && verifiedAccess) {
        evidence.reviewer = {
          evidenceSource: "emulator-case",
          ...(signIn && { signIn }),
          ...(proof.redactedResult && { redactedResult: proof.redactedResult }),
          ...(attempt &&
            proof.scope !== "anonymous" && { reviewerAttemptId: attempt.id }),
          runId,
          status: proof.status,
          scope: proof.scope,
          observation: proof.observation,
          toolName: proof.toolName,
        };
      } else {
        evidence.checks.push({
          id: "reviewer.identity",
          title: "Reviewer identity",
          status: proof.status === "failed" ? "failed" : "unverified",
          observation:
            proof.status === "failed" ||
            !attempted ||
            proof.scope === "unverified"
              ? proof.observation
              : "The case ran, but its connection could not be tied to the latest successful reviewer sign-in.",
          nextAction: "Rehearse with the intended reviewer account.",
          runId,
        });
      }
      if (proof.mediaGap)
        evidence.checks.push({
          id: "reviewer.media",
          title: "Emulator recording",
          status: "unverified",
          observation: proof.mediaGap,
          nextAction: "Rerun the reviewer case and preview the recording.",
          runId,
        });
      evidence.caseResults = [
        {
          caseId: proof.caseId,
          status:
            proof.status === "passed" && !attempted
              ? "unverified"
              : proof.status,
          runId,
          observation: proof.observation,
        },
      ];
      evidence.media = (proof.media ?? [])
        .filter((m) => m.runId === runId && m.caseId === proof.caseId)
        .map((m) => ({
          id: m.id,
          kind: m.kind,
          filename: m.name,
          runId,
          approved:
            previous?.evidence.media.some(
              (old) => old.id === m.id && old.approved,
            ) ?? false,
        }));
    }
  }
  if (evidence.reviewer?.signIn === "human-assisted")
    evidence.checks.push({
      id: "reviewer.unassisted-sign-in",
      title: "Reviewer sign-in without assistance",
      status: "unverified",
      runId: evidence.reviewer.runId,
      observation:
        "The account and tool result were verified after a person completed sign-in. Unassisted sign-in still needs a clean run.",
      nextAction:
        "Start a fresh reviewer attempt with the credentials intended for the directory.",
    });
  const update = input.events.some(
    (e) =>
      e.kind === "status" &&
      !e.uncertain &&
      ["submitted", "published"].includes(e.state ?? ""),
  );
  return { evidence, update };
}

export async function resolvePackMedia(
  convex: ConvexHttpClient,
  scope: PackScope,
  media: PublishingPackMedia[],
) {
  const groups = new Map<string, string[]>();
  for (const item of media) {
    if (item.runId) {
      const group = groups.get(item.runId) ?? [];
      group.push(item.id);
      groups.set(item.runId, group);
    }
  }
  const results = await Promise.all(
    Array.from(
      groups,
      ([runId, ids]) =>
        convex.query(
          makeFunctionReference<"query">("directoryRehearsalMedia:resolve"),
          { ...scope, runId, ids },
        ) as Promise<{ id: string; url: string; sha256: string }[]>,
    ),
  );
  return results.flat().filter((m) => typeof m.url === "string");
}
