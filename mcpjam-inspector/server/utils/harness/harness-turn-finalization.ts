import { commitHarnessSessionState } from "./harness-session-state.js";
import type { HarnessOwnerRef } from "./harness-session-state.js";
import type {
  HarnessFinalizationEvidence,
  HarnessTurnEvidenceCollector,
} from "../turn-result.js";

export async function commitSuspendedHarnessState(input: {
  continuation: { owner: HarnessOwnerRef; leaseId: string; stateVersion: number };
  harnessSessionId: string;
  resumeState: unknown;
  computerId: string;
  runtimeFingerprint: string;
  awaitingApproval: boolean;
  guardedApprovalIds?: string[];
  bearer: string;
  signal: AbortSignal;
}): Promise<boolean> {
  return commitHarnessSessionState({
    owner: input.continuation.owner,
    leaseId: input.continuation.leaseId,
    expectedStateVersion: input.continuation.stateVersion,
    harnessSessionId: input.harnessSessionId,
    resumeState: input.resumeState,
    computerId: input.computerId,
    runtimeFingerprint: input.runtimeFingerprint,
    awaitingApproval: input.awaitingApproval,
    ...(input.guardedApprovalIds
      ? { guardedApprovalIds: input.guardedApprovalIds }
      : {}),
    bearer: input.bearer,
    signal: input.signal,
  });
}

export async function persistSuspendedHarnessTurn<TSnapshot>(input: {
  suspend: () => Promise<TSnapshot>;
  capture: (snapshot: TSnapshot) => void;
  commit: (snapshot: TSnapshot) => Promise<boolean>;
  destroy: () => Promise<void>;
}): Promise<boolean> {
  const snapshot = await input.suspend();
  input.capture(snapshot);
  const committed = await input.commit(snapshot);
  await input.destroy();
  return committed;
}

export function createHarnessTurnFinalizer(input: {
  evidence: HarnessTurnEvidenceCollector;
  captureContext: () => Parameters<HarnessTurnEvidenceCollector["capture"]>[1];
  onEvidence: (evidence: HarnessFinalizationEvidence) => void;
  onCommit: (committed: boolean) => void;
  harnessSessionId: () => string;
  computerId: string;
  runtimeFingerprint: string;
  currentAuthorization: () => Promise<string>;
  signal: AbortSignal;
  teardownTimeoutMs: number;
}) {
  type Snapshot = NonNullable<Parameters<HarnessTurnEvidenceCollector["capture"]>[0]>;
  let snapshot: Snapshot | undefined;
  const capture = (nextSnapshot?: Snapshot) => {
    if (nextSnapshot) snapshot = nextSnapshot;
    input.onEvidence(input.evidence.capture(snapshot, input.captureContext()));
  };
  const commitSuspended = async (
    continuation: { owner: HarnessOwnerRef; leaseId: string; stateVersion: number },
    suspendedSnapshot: Snapshot | undefined,
    resumeState: unknown,
    awaitingApproval: boolean,
    guardedApprovalIds?: string[],
  ) => {
    const committed = await commitSuspendedHarnessState({
      continuation,
      harnessSessionId: input.harnessSessionId(),
      resumeState,
      computerId: input.computerId,
      runtimeFingerprint: input.runtimeFingerprint,
      awaitingApproval,
      ...(guardedApprovalIds ? { guardedApprovalIds } : {}),
      bearer: await input.currentAuthorization(),
      signal: AbortSignal.any([
        input.signal,
        AbortSignal.timeout(input.teardownTimeoutMs),
      ]),
    });
    input.onCommit(committed);
    capture(suspendedSnapshot);
    return committed;
  };
  return { capture, commitSuspended };
}
