import { withDeadline } from "../run-supervisor/deadline.js";
import { abortable } from "../../services/sessionSimulation/target-discovery.js";
import {
  commitHarnessSessionState,
  type EvalHarnessSessionCommitPayload,
  type HarnessCallerSessionCommitPayload,
  type HarnessOwnerRef,
  type HarnessResumePayload,
} from "./harness-session-state.js";
import type { LocalHarnessExecutionTarget } from "./local/local-turn.js";
import type { TrustedHarnessSandboxBinding } from "./resolve-sandbox.js";

export type EvalHarnessTurnOptions = {
  evalIterationId?: string;
  evalExecutionAttemptId?: string;
  evalRunId?: string;
  evalHostConfigId?: string;
  evalRequireResume?: boolean;
};

export function evalHarnessTurnOptionsFrom(options: EvalHarnessTurnOptions) {
  return {
    ...(options.evalIterationId
      ? { evalIterationId: options.evalIterationId }
      : {}),
    ...(options.evalExecutionAttemptId
      ? { evalExecutionAttemptId: options.evalExecutionAttemptId }
      : {}),
    ...(options.evalRunId ? { evalRunId: options.evalRunId } : {}),
    ...(options.evalHostConfigId
      ? { evalHostConfigId: options.evalHostConfigId }
      : {}),
    ...(options.evalRequireResume ? { evalRequireResume: true } : {}),
  };
}

export function createEvalHarnessOwnerRef(args: {
  projectId?: string;
  harnessId: HarnessOwnerRef["harnessId"];
  evalIterationId?: string;
  evalExecutionAttemptId?: string;
  evalRunId?: string;
  evalHostConfigId?: string;
  modelId?: string;
  harnessSandboxBinding?: TrustedHarnessSandboxBinding;
  harnessExecutionTarget?: LocalHarnessExecutionTarget;
}): HarnessOwnerRef {
  if (
    !args.projectId ||
    !args.evalIterationId ||
    !args.evalExecutionAttemptId ||
    !args.evalHostConfigId ||
    !args.modelId
  ) {
    throw new Error(
      "Eval harness continuity is missing its active attempt or frozen configuration.",
    );
  }

  if (args.harnessSandboxBinding) {
    const binding = args.harnessSandboxBinding;
    if (!binding.sandboxRowId || !binding.sandboxId) {
      throw new Error(
        "Eval harness continuity is missing its resolved computer.",
      );
    }
    return {
      projectId: args.projectId,
      harnessId: args.harnessId,
      ownerType: "eval-case",
      evalIterationId: args.evalIterationId,
      evalExecutionAttemptId: args.evalExecutionAttemptId,
      ...(args.evalRunId ? { evalRunId: args.evalRunId } : {}),
      evalHostConfigId: args.evalHostConfigId,
      evalSandboxRowId: binding.sandboxRowId,
      evalSandboxId: binding.sandboxId,
      modelId: args.modelId,
    };
  }

  const target = args.harnessExecutionTarget;
  if (!target) {
    throw new Error(
      "Eval harness continuity is missing its resolved computer.",
    );
  }
  return {
    projectId: args.projectId,
    harnessId: args.harnessId,
    ownerType: "eval-case",
    evalIterationId: args.evalIterationId,
    evalExecutionAttemptId: args.evalExecutionAttemptId,
    ...(args.evalRunId ? { evalRunId: args.evalRunId } : {}),
    evalHostConfigId: args.evalHostConfigId,
    evalLocalMachineId: target.machineId,
    evalLocalWorkspaceGrantId: target.workspaceGrantId,
    evalLocalRuntimeId: target.runtimeId,
    modelId: args.modelId,
  };
}

export function assertEvalResumeCheckpoint(
  required: boolean,
  state: HarnessResumePayload | null | undefined,
): void {
  if (required && (!state?.harnessSessionId || state.resumeState == null)) {
    throw new Error("Eval follow-up cannot restore its harness checkpoint.");
  }
}

/** These adapters accept a generic checkpoint even when the native conversation id is missing. */
export function requiredEvalNativeSessionId(
  required: boolean,
  harnessId: HarnessOwnerRef["harnessId"],
  state: HarnessResumePayload | null | undefined,
): string | undefined {
  if (!required) return undefined;
  const keys: Partial<Record<HarnessOwnerRef["harnessId"], string>> = {
    "claude-code": "claudeSessionId",
    "copilot-cli": "threadId",
    opencode: "openCodeSessionId",
  };
  const key = keys[harnessId];
  if (!key) return undefined;
  const snapshot = state?.resumeState;
  if (snapshot && typeof snapshot === "object" &&
      "harnessId" in snapshot && snapshot.harnessId === harnessId &&
      "data" in snapshot && snapshot.data && typeof snapshot.data === "object") {
    const id: unknown = Reflect.get(snapshot.data, key);
    if (typeof id === "string" && id.trim() && !/[\0\r\n]/.test(id)) return id;
  }
  throw new Error("Eval follow-up cannot restore its native harness checkpoint.");
}

export function assertEvalHarnessClaimIdentity(args: {
  sourceType?: string;
  evalIterationId?: string;
  projectId?: string;
  authHeader?: string;
  owner?: HarnessOwnerRef;
}): void {
  if (
    args.sourceType === "eval" &&
    !(args.evalIterationId && args.projectId && args.authHeader && args.owner)
  ) {
    throw new Error(
      "Eval harness continuity is missing its authorized iteration identity.",
    );
  }
}

export function evalHarnessOwnerForTurn(
  sourceType: string | undefined,
  options: Omit<
    Parameters<typeof createEvalHarnessOwnerRef>[0],
    "harnessId" | "modelId"
  >,
  harnessId: HarnessOwnerRef["harnessId"],
  modelId?: string,
): HarnessOwnerRef | undefined {
  return sourceType === "eval"
    ? createEvalHarnessOwnerRef({ ...options, harnessId, modelId })
    : undefined;
}

export function assertEvalNativeResumeFailure(
  sourceType: string | undefined,
  required: boolean | undefined,
): void {
  if (sourceType === "eval" && required) {
    throw new Error(
      "Eval follow-up cannot restore its native harness checkpoint.",
    );
  }
}

export function evalHarnessCommitOwner(owner: HarnessOwnerRef) {
  if (
    owner.ownerType !== "eval-case" ||
    !owner.evalIterationId ||
    !owner.evalExecutionAttemptId ||
    !owner.evalHostConfigId ||
    !owner.modelId
  ) {
    throw new Error("Eval harness checkpoint is missing its owner identity.");
  }
  return {
    ownerType: "eval-case" as const,
    projectId: owner.projectId,
    evalIterationId: owner.evalIterationId,
    evalExecutionAttemptId: owner.evalExecutionAttemptId,
    ...(owner.evalRunId ? { evalRunId: owner.evalRunId } : {}),
    evalHostConfigId: owner.evalHostConfigId,
    ...(owner.evalSandboxRowId
      ? { evalSandboxRowId: owner.evalSandboxRowId }
      : {}),
    ...(owner.evalSandboxId ? { evalSandboxId: owner.evalSandboxId } : {}),
    ...(owner.evalLocalMachineId
      ? { evalLocalMachineId: owner.evalLocalMachineId }
      : {}),
    ...(owner.evalLocalWorkspaceGrantId
      ? { evalLocalWorkspaceGrantId: owner.evalLocalWorkspaceGrantId }
      : {}),
    ...(owner.evalLocalRuntimeId
      ? { evalLocalRuntimeId: owner.evalLocalRuntimeId }
      : {}),
    modelId: owner.modelId,
  };
}

export function commitEvalHarnessCheckpoint(
  checkpoint: EvalHarnessSessionCommitPayload,
  bearer: string,
  signal?: AbortSignal,
) {
  return commitHarnessSessionState({
    owner: {
      projectId: checkpoint.projectId,
      harnessId: checkpoint.harnessId,
      ownerType: checkpoint.ownerType,
      evalIterationId: checkpoint.evalIterationId,
      evalExecutionAttemptId: checkpoint.evalExecutionAttemptId,
      ...(checkpoint.evalRunId ? { evalRunId: checkpoint.evalRunId } : {}),
      evalHostConfigId: checkpoint.evalHostConfigId,
      ...(checkpoint.evalSandboxRowId
        ? { evalSandboxRowId: checkpoint.evalSandboxRowId }
        : {}),
      ...(checkpoint.evalSandboxId
        ? { evalSandboxId: checkpoint.evalSandboxId }
        : {}),
      ...(checkpoint.evalLocalMachineId
        ? { evalLocalMachineId: checkpoint.evalLocalMachineId }
        : {}),
      ...(checkpoint.evalLocalWorkspaceGrantId
        ? { evalLocalWorkspaceGrantId: checkpoint.evalLocalWorkspaceGrantId }
        : {}),
      ...(checkpoint.evalLocalRuntimeId
        ? { evalLocalRuntimeId: checkpoint.evalLocalRuntimeId }
        : {}),
      modelId: checkpoint.modelId,
    },
    leaseId: checkpoint.leaseId,
    expectedStateVersion: checkpoint.expectedStateVersion,
    harnessSessionId: checkpoint.harnessSessionId,
    resumeState: checkpoint.resumeState,
    computerId: checkpoint.computerId,
    runtimeFingerprint: checkpoint.runtimeFingerprint,
    ...(checkpoint.skillsHash ? { skillsHash: checkpoint.skillsHash } : {}),
    ...(checkpoint.awaitingApproval ? { awaitingApproval: true } : {}),
    bearer,
    ...(signal ? { signal } : {}),
  });
}

export class EvalHarnessCheckpointCommitError extends Error {
  readonly code = "eval_harness_checkpoint_commit_failed";

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "EvalHarnessCheckpointCommitError";
  }
}

export function assertEvalCheckpointMatchesOwner(
  checkpoint: HarnessCallerSessionCommitPayload | undefined,
  expectedOwner: HarnessOwnerRef,
): asserts checkpoint is EvalHarnessSessionCommitPayload {
  if (checkpoint?.ownerType !== "eval-case") {
    throw new EvalHarnessCheckpointCommitError(
      "Eval harness turn did not return its native session checkpoint.",
    );
  }

  const actualOwner = evalHarnessCommitOwner({
    projectId: checkpoint.projectId,
    harnessId: checkpoint.harnessId,
    ownerType: checkpoint.ownerType,
    evalIterationId: checkpoint.evalIterationId,
    evalExecutionAttemptId: checkpoint.evalExecutionAttemptId,
    ...(checkpoint.evalRunId ? { evalRunId: checkpoint.evalRunId } : {}),
    evalHostConfigId: checkpoint.evalHostConfigId,
    ...(checkpoint.evalSandboxRowId
      ? { evalSandboxRowId: checkpoint.evalSandboxRowId }
      : {}),
    ...(checkpoint.evalSandboxId
      ? { evalSandboxId: checkpoint.evalSandboxId }
      : {}),
    ...(checkpoint.evalLocalMachineId
      ? { evalLocalMachineId: checkpoint.evalLocalMachineId }
      : {}),
    ...(checkpoint.evalLocalWorkspaceGrantId
      ? { evalLocalWorkspaceGrantId: checkpoint.evalLocalWorkspaceGrantId }
      : {}),
    ...(checkpoint.evalLocalRuntimeId
      ? { evalLocalRuntimeId: checkpoint.evalLocalRuntimeId }
      : {}),
    modelId: checkpoint.modelId,
  });
  const expected = evalHarnessCommitOwner(expectedOwner);
  const expectedComputerId = expectedOwner.evalSandboxRowId ??
    (expectedOwner.evalLocalMachineId && expectedOwner.evalLocalRuntimeId
      ? `${expectedOwner.evalLocalMachineId}:${expectedOwner.evalLocalRuntimeId}`
      : undefined);
  if (
    checkpoint.harnessId !== expectedOwner.harnessId ||
    !expectedComputerId ||
    checkpoint.computerId !== expectedComputerId
  ) {
    throw new EvalHarnessCheckpointCommitError(
      "Eval harness checkpoint target does not match the active attempt.",
    );
  }
  const actualRecord: Record<string, unknown> = actualOwner;
  const expectedRecord: Record<string, unknown> = expected;
  const keys = new Set([
    ...Object.keys(actualRecord),
    ...Object.keys(expectedRecord),
  ]);
  if ([...keys].some((key) => actualRecord[key] !== expectedRecord[key])) {
    throw new EvalHarnessCheckpointCommitError(
      "Eval harness checkpoint identity does not match the active attempt.",
    );
  }
}

export async function commitEvalHarnessTurnCheckpoint(
  checkpoint: HarnessCallerSessionCommitPayload | undefined,
  authorization: string | (() => Promise<string>),
  expectedOwner: HarnessOwnerRef,
  parentSignal: AbortSignal | undefined,
  remainingTurnMs: number,
): Promise<void> {
  const deadline = withDeadline(parentSignal, Math.min(30_000, remainingTurnMs), "turn");
  try {
    assertEvalCheckpointMatchesOwner(checkpoint, expectedOwner);
    deadline.signal.throwIfAborted();
    const bearer = typeof authorization === "string"
      ? authorization
      : await abortable(authorization(), deadline.signal);
    deadline.signal.throwIfAborted();
    if (!bearer) {
      throw new EvalHarnessCheckpointCommitError(
        "Eval harness checkpoint requires the iteration's user authorization.",
      );
    }
    const saved = await commitEvalHarnessCheckpoint(checkpoint, bearer, deadline.signal);
    if (!saved) {
      throw new Error("Eval harness checkpoint could not be committed.");
    }
  } catch (cause) {
    if (cause instanceof EvalHarnessCheckpointCommitError) throw cause;
    throw new EvalHarnessCheckpointCommitError(
      "Eval harness checkpoint could not be committed.",
      { cause },
    );
  } finally {
    deadline.dispose();
  }
}
