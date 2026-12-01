import { commitHarnessSessionState, type HarnessOwnerRef } from "./harness-session-state.js";
import type {
  HarnessFinalizationEvidence,
  HarnessTurnEvidenceCollector,
} from "../turn-result.js";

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
    const committed = await commitHarnessSessionState({
      owner: continuation.owner,
      leaseId: continuation.leaseId,
      expectedStateVersion: continuation.stateVersion,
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
