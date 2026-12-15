import type { ConvexHttpClient } from "convex/browser";
import { finalizeEvalIteration } from "./finalize-iteration.js";

export class LiveSkillStartError extends Error {}

// The row is already running. A failed acknowledgement (even "not found")
// concerns the runtime attempt, not necessarily the run. Settle this row
// before the case refusal handler closes its untouched repetitions.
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
