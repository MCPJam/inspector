/**
 * The goal judge's answer for one iteration, read live for screens whose
 * iteration rows don't carry it. The platform decides the answer; this only
 * reads it.
 *
 * Read through `useQueries`, which returns a failed read instead of throwing
 * it: a deployment that predates the query gives no answer, so the screen
 * shows no judge row rather than failing around it.
 */

import { useMemo } from "react";
import { useQueries } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { GoalJudgeResult } from "@mcpjam/sdk/contract";
import { useActorCanQuery } from "@/hooks/use-actor-can-query";

const getTestIterationGoalJudge = makeFunctionReference<
  "query",
  { iterationId: string },
  GoalJudgeResult | null
>("testSuites:getTestIterationGoalJudge");

/** `undefined` while it loads, without an iteration, and when the read fails. */
export function useIterationGoalJudge(
  iterationId: string | null | undefined,
): GoalJudgeResult | undefined {
  const canQuery = useActorCanQuery();
  const queries = useMemo(
    (): Parameters<typeof useQueries>[0] =>
      canQuery && iterationId
        ? {
            goalJudge: {
              query: getTestIterationGoalJudge,
              args: { iterationId },
            },
          }
        : {},
    [canQuery, iterationId],
  );
  const answer = useQueries(queries).goalJudge;
  return useMemo(() => {
    if (answer instanceof Error) {
      console.warn(
        "[Goal judge] Could not read this iteration's result, so no judge row is shown.",
        answer,
      );
      return undefined;
    }
    return answer ?? undefined;
  }, [answer]);
}
