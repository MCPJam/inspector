import type { ConvexReactClient } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { authoringApi, type Revision } from "./authoring-api";
import type { CasePredicates, Predicate } from "@/shared/eval-matching";

export type BenchmarkCase = {
  _id: string;
  title: string;
  testSuiteId: string;
  caseKey?: string;
  lastSdkWriteAt?: number;
  evalScenarioRevisionId?: string;
  predicates?: CasePredicates;
  successPredicates?: Predicate[];
  suppressedSuiteStandardCheckIds?: string[];
  judgeConfigOverride?: { goalCompletion?: { enabled?: boolean } };
};

const getTestCase = makeFunctionReference<
  "query",
  { testCaseId: string; includeRevisionNumber: true },
  (BenchmarkCase & { revisionNumber?: number }) | null
>("testSuites:getTestCase");

export function isSdkManagedCase(row: BenchmarkCase): boolean {
  return (
    row.lastSdkWriteAt !== undefined ||
    row.caseKey?.startsWith("hash:") === true ||
    row.caseKey?.startsWith("external:") === true
  );
}

export async function readPinSelection(
  client: Pick<ConvexReactClient, "query">,
  projectId: string,
  suiteId: string,
  testCaseId: string,
  revision: Revision,
) {
  const row = await client.query(getTestCase, {
    testCaseId,
    includeRevisionNumber: true,
  });
  if (
    !row ||
    row._id !== testCaseId ||
    row.testSuiteId !== suiteId ||
    typeof row.revisionNumber !== "number" ||
    !Number.isSafeInteger(row.revisionNumber) ||
    row.revisionNumber < 0
  )
    throw new Error("This case is unavailable. Select it again from the Benchmark.");
  if (isSdkManagedCase(row))
    throw new Error("Automated reports update this case. Choose a case you can edit in Inspector.");

  const previous = row.evalScenarioRevisionId ?? null;
  if (previous === revision._id)
    return { previousRevision: revision.revision, adoption: null };
  if (
    revision.goalCompletion?.role === "required" &&
    row.judgeConfigOverride?.goalCompletion?.enabled === false
  )
    throw new Error("Enable the goal judge on this case or clear its override before pinning the Journey.");

  const pinned = previous
    ? await client.query(authoringApi.revision, { projectId, revisionId: previous })
    : null;
  if (
    previous &&
    (!pinned ||
      pinned.scenarioId !== revision.scenarioId ||
      pinned.revision >= revision.revision)
  )
    throw new Error("Choose an unpinned case or a case pinned to an earlier revision of this Journey.");

  return {
    previousRevision: pinned?.revision,
    adoption: {
      testCaseId,
      adoptJourney: {
        revisionId: revision._id,
        previous,
        expectedCaseRevisionNumber: row.revisionNumber,
      },
    },
  };
}

export type JourneyPin = {
  testCaseId: string;
  previous: string;
  revision: number;
  revisionNumber: number;
};

export const addJourney = makeFunctionReference<
  "mutation",
  {
    projectId: string;
    suiteId: string;
    revisionId: string;
    target?: {
      testCaseId: string;
      previous: string | null;
      expectedCaseRevisionNumber: number;
    };
  },
  string
>("testSuites:addJourney");
