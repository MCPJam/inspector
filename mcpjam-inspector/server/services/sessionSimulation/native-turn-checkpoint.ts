import {
  persistChatSessionToConvex,
  type PersistChatOutcome,
  type PersistedTurnTrace,
} from "../../utils/chat-ingestion.js";
import type { HarnessSessionCommitPayload } from "../../utils/harness/harness-session-state.js";
import {
  failedHarnessPersist,
  requirePersistedHarnessTurn,
} from "./harness-persistence.js";

type IngestOptions = Parameters<typeof persistChatSessionToConvex>[0];
type PersistOptions = Omit<
  IngestOptions,
  "harnessSessionCommit" | "sessionMessages" | "swarmInputOrigins" | "turnTrace"
>;

export async function persistNativeTurnCheckpoint(
  args: Pick<IngestOptions, "swarmInputOrigins"> & {
    options: PersistOptions;
    sessionMessages: NonNullable<IngestOptions["sessionMessages"]>;
    turnTrace: PersistedTurnTrace;
    commit: HarnessSessionCommitPayload;
    requestId?: string;
    projectId: string;
    journeyRunId?: string;
    hostId?: string;
    bearer: string;
  },
): Promise<PersistChatOutcome> {
  const { options, sessionMessages, turnTrace, commit } = args;
  const outcome = await persistChatSessionToConvex({
    ...options,
    requireTraceReceipt: true,
    sessionMessages,
    swarmInputOrigins: args.swarmInputOrigins,
    turnTrace,
    harnessSessionCommit: commit,
  }).catch(failedHarnessPersist(commit));
  await requirePersistedHarnessTurn({
    outcome,
    commit,
    requestId: args.requestId,
    requireTraceReceipt: true,
    projectId: args.projectId,
    ...(args.journeyRunId ? { journeyRunId: args.journeyRunId } : {}),
    ...(args.hostId ? { hostId: args.hostId } : {}),
    bearer: args.bearer,
  });
  return outcome;
}
