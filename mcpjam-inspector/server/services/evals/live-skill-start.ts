import { isEvalIterationTerminalStatus } from "@mcpjam/sdk/contract";
import type { ConvexHttpClient } from "convex/browser";
import { finalizeEvalIteration } from "./finalize-iteration.js";

export class LiveSkillStartError extends Error {}

/** Both the case lookup and the start response can return a finished row. */
export function assertLiveSkillRowOpen(row: unknown) {
  if (row && typeof row === "object" && "status" in row && isEvalIterationTerminalStatus(row.status)) {
    throw new LiveSkillStartError("This iteration has finished. Check the saved round before retrying.");
  }
}

// The start may have committed. Settle this row before the case refusal
// handler closes its untouched repetitions. The finalizer rechecks the row.
export async function failLiveSkillStart(
  convexClient: ConvexHttpClient,
  iterationId: string,
  startedAt: number,
  cause: unknown,
): Promise<never> {
  const failure = new LiveSkillStartError(
    "The runner could not confirm the iteration for live skills. Start a new round.",
    { cause },
  );
  await finalizeEvalIteration({
    convexClient,
    iterationId,
    startedAt,
    status: "setup_failed",
    passed: false,
    resultSource: "reported",
    toolsCalled: [],
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    messages: [],
    error: failure.message,
    metadata: { evalExecutionFailure: { phase: "setup", reason: "setup_failed" } },
  });
  throw failure;
}
