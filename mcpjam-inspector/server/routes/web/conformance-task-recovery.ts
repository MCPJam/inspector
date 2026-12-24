import type { MCPTasksConformanceResult, TaskPollCursor } from "@mcpjam/sdk";
import { type MCPTasksRunGroup, toConformanceReport } from "@mcpjam/sdk/browser";
import { makeFunctionReference } from "convex/server";
import {
  applyTaskStep,
  timeoutSnapshot,
  type TaskRunState,
} from "../../../shared/conformance-task-state.js";
import { createConvexClient } from "../../services/evals/route-helpers.js";
import { recordCreatedTask } from "../../services/hosted-task-registry.js";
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
  bearer: string,
  identity: Identity,
  connectionId: string | null,
  snapshot: string,
  checkIds: MCPTasksRunGroup["checkIds"]
) {
  const { projectId, serverId } = identity;
  let registration: Promise<boolean> | undefined;
  return {
    onCreated(task: Pick<TaskPollCursor, "taskId" | "wire">) {
      registration = recordCreatedTask(
        { bearer, projectId, serverId, connectionId: connectionId ?? undefined },
        task
      ).catch(() => {
        reportRouteFailure("Tasks registry write failed", new Error("Registry unavailable"), {
          source: "web.conformance.tasks.registry",
          hop: "mcpjam_internal",
        });
        return false;
      });
    },
    async save(result: MCPTasksConformanceResult) {
      // The registry identifies the task. Only this run's cursor knows which
      // checks finished and which input requests have already been answered.
      try {
        const state: TaskRunState = JSON.parse(snapshot);
        if (!state.inFlight || !Array.isArray(state.results) || !state.options)
          throw new Error("Invalid task state");
        applyTaskStep(state, result, checkIds);
        const preview = timeoutSnapshot(state, result.target);
        const client = createConvexClient(bearer, AbortSignal.timeout(10_000));
        await client.mutation(checkpoint, {
          ...identity,
          state: JSON.stringify(state),
          report: JSON.stringify(toConformanceReport(preview)),
        });
      } catch {
        // The original tab can still save the response through its usual path.
        reportRouteFailure("Tasks checkpoint failed", new Error("Checkpoint unavailable"), {
          source: "web.conformance.tasks.checkpoint",
          hop: "mcpjam_internal",
        });
      }
      await registration;
    },
  };
}
