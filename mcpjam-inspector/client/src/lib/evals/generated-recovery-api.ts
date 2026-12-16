import { makeFunctionReference } from "convex/server";
import type { EvalAuthoringDraft } from "@mcpjam/sdk/contract";
import type { AuthoringStatus } from "@/lib/apis/eval-authoring-api";

/** One generation that still has tests waiting, newest first. */
export type PendingGeneratedGroup = {
  jobId: string;
  status: AuthoringStatus["status"];
  phase: string;
  running: boolean;
  createdAt: number;
  createdBy: { userId: string; name: string } | null;
  availableTools: NonNullable<AuthoringStatus["availableTools"]>;
  suiteServers: string[];
  drafts: EvalAuthoringDraft[];
};

/** Generated tests a suite never added (`evalAuthoringRecovery.ts`). */
export type PendingGenerated = {
  waitingCount: number;
  running: boolean;
  groups: PendingGeneratedGroup[];
};

export const pendingGeneratedRef = makeFunctionReference<
  "query",
  { suiteId: string },
  PendingGenerated
>("evalAuthoringRecovery:pendingGenerated");

export const dismissGeneratedRef = makeFunctionReference<
  "mutation",
  { suiteId: string; draftIds?: string[] },
  { dismissedIds: string[] }
>("evalAuthoringRecovery:dismissGenerated");

export const restoreGeneratedRef = makeFunctionReference<
  "mutation",
  { suiteId: string; draftIds: string[] },
  { restoredIds: string[] }
>("evalAuthoringRecovery:restoreGenerated");
