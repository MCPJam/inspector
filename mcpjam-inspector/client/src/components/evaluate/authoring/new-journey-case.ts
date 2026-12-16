import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { ConvexReactClient } from "convex/react";
import type { Revision } from "./authoring-api";
import type { benchmarkApi } from "./benchmark-api";
import { readPinSelection, updateTestCase } from "./journey-pin-api";

export function newJourneyCaseInput(revision: Revision) {
  const { title, steps } = revision.content.caseDefinition;
  const prompt = steps.find((step) => step.kind === "prompt");
  const query = prompt?.kind === "prompt" ? prompt.prompt : "";
  const expectedOutput = revision.goal.goal;
  if (!steps.length || !expectedOutput.trim() || (prompt && !query.trim()))
    throw new Error(
      "Add valid scripted steps and a goal before creating a case.",
    );
  const models: [] = [];
  return { title, query, expectedOutput, steps, models };
}

export async function createAndPinJourneyCase({
  client,
  create,
  update,
  projectId,
  suiteId,
  revision,
  idempotencyKey,
  onCreated,
}: {
  client: Pick<ConvexReactClient, "query">;
  create: (
    args: FunctionArgs<typeof benchmarkApi.createCase>,
  ) => Promise<string>;
  update: (
    args: FunctionArgs<typeof updateTestCase>,
  ) => Promise<FunctionReturnType<typeof updateTestCase>>;
  projectId: string;
  suiteId: string;
  revision: Revision;
  idempotencyKey: string;
  onCreated: (id: string) => void;
}) {
  const caseId = await create({
    ...newJourneyCaseInput(revision),
    suiteId,
    idempotencyKey,
  });
  onCreated(caseId);
  const selection = await readPinSelection(
    client,
    projectId,
    suiteId,
    caseId,
    revision,
  );
  if (!selection.adoption) return;
  if (
    selection.adoption.adoptJourney.previous !== null ||
    selection.adoption.adoptJourney.expectedCaseRevisionNumber !== 1
  )
    throw new Error(
      "The new case changed. Review this same case before pinning; no changes were overwritten.",
    );
  const row = await update(selection.adoption);
  if (row._id !== caseId || row.evalScenarioRevisionId !== revision._id)
    throw new Error(
      "Couldn't confirm the pin. Review this same case to check it.",
    );
}
