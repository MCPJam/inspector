import { describeError, type MCPTasksConformanceResult } from "@mcpjam/sdk";
import { type MCPTasksRunGroup, toConformanceReport } from "@mcpjam/sdk/browser";
import { makeFunctionReference } from "convex/server";
import {
  applyTaskStep,
  timeoutSnapshot,
  type TaskRunState,
} from "../../../shared/conformance-task-state.js";
import { createConvexClient } from "../../services/evals/route-helpers.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";

type Identity = {
  projectId: string;
  serverId: string;
  runId: string;
  version: number;
};

export const consumeTaskStep = makeFunctionReference<
  "mutation",
  Identity & { authorizedConnectionId: string | null; checkpointStep: boolean },
  { request: string; remaining: number; state?: string } | null
>("conformanceTaskProgress:consume");

const checkpoint = makeFunctionReference<
  "mutation",
  Identity & { state: string; report: string },
  boolean
>("conformanceTaskProgress:checkpoint");

export function hostedTaskRecovery(
  getBearer: () => Promise<string>,
  identity: Identity,
  snapshot: string,
  checkIds: MCPTasksRunGroup["checkIds"]
) {
  return {
    async save(result: MCPTasksConformanceResult) {
      try {
        const state: TaskRunState = JSON.parse(snapshot);
        if (!state.inFlight || !Array.isArray(state.results) || !state.options)
          throw new Error("Invalid task state");
        applyTaskStep(state, result, checkIds);
        const preview = timeoutSnapshot(state, result.target);
        const client = createConvexClient(await getBearer(), AbortSignal.timeout(10_000));
        await client.mutation(checkpoint, {
          ...identity,
          state: JSON.stringify(state),
          report: JSON.stringify(toConformanceReport(preview)),
        });
      } catch (error) {
        // The original tab can still save the response through its usual path.
        reportRouteFailure("Tasks checkpoint failed", new Error("Checkpoint unavailable"), {
          // Classify the real error without logging raw task state from a
          // JSON parser or a rejected checkpoint mutation.
          normalized: describeError(error),
          source: "web.conformance.tasks.checkpoint",
          hop: "mcpjam_internal",
        });
      }
    },
  };
}
