/**
 * The public projection of a row's `judges.goalCompletion`: where one eval
 * iteration or goal run session stands with the goal judge, as the platform
 * decides it.
 *
 * Re-read through the SDK's contract rather than passed through, so only its
 * fields cross the boundary. OMITTED, never nulled, when the row carries none
 * (a platform that predates the field) or carries a value this build cannot
 * read, such as a status added after it shipped: a caller gets no answer
 * rather than a guess.
 */
import { goalJudgeResultSchema } from "@mcpjam/sdk/contract";
import type { PlatformJudgeResults } from "@mcpjam/sdk/platform";

export function toGoalJudgeResultProjection(judges: unknown): {
  judges?: PlatformJudgeResults;
} {
  if (!judges || typeof judges !== "object" || !("goalCompletion" in judges)) {
    return {};
  }
  const parsed = goalJudgeResultSchema.safeParse(judges.goalCompletion);
  return parsed.success ? { judges: { goalCompletion: parsed.data } } : {};
}
