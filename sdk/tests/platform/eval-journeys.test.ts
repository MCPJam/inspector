import { expect, it } from "vitest";
import {
  hostedSaveEvalJourneySchema,
  saveEvalJourneySchema,
} from "../../src/platform/eval-journeys.js";
import { saveEvalJourneyOperation } from "../../src/platform/eval-journey-operations.js";

const body = {
  journeyId: "goal",
  idempotencyKey: "save",
  expectedHeadRevision: 0,
  caseDefinition: { title: "Find available items", steps: [] },
};
const simulation = { personaModel: "hosted", userPlan: "", maxTurns: 2 };
const prompt = { kind: "prompt", id: "a", prompt: "List available items" };

it.each([0, 1, 4])(
  "preserves settings and %i prefix turns through the hosted operation",
  (count) => {
    const steps = Array.from({ length: count }, (_, i) => ({
      ...prompt,
      id: String(i),
    }));
    const input = {
      ...body,
      caseDefinition: { ...body.caseDefinition, steps },
      simulation,
    };
    const operation = { project: "project", ...input };
    expect(
      saveEvalJourneyOperation.inputSchema.parse(
        JSON.parse(JSON.stringify(operation))
      )
    ).toEqual(operation);
    expect(hostedSaveEvalJourneySchema.parse(input)).toEqual(input);
    expect(saveEvalJourneySchema.safeParse(input).success).toBe(false);
  }
);

it("preserves scripted bytes and rejects empty scripts without simulation", () => {
  const input = {
    ...body,
    caseDefinition: { ...body.caseDefinition, steps: [prompt] },
  };
  expect(JSON.stringify(hostedSaveEvalJourneySchema.parse(input))).toEqual(
    JSON.stringify(saveEvalJourneySchema.parse(input))
  );
  expect(
    saveEvalJourneyOperation.inputSchema.safeParse({
      ...body,
      project: "project",
    }).success
  ).toBe(false);
});

it("refuses missing configuration, invalid limits and non-text prefixes", () => {
  for (const change of [
    { maxTurns: 0 },
    { maxTurns: 21 },
    { maxTurns: 1.5 },
    { personaModel: " " },
    { userPlan: undefined },
    { temperature: 1 },
  ]) {
    expect(
      hostedSaveEvalJourneySchema.safeParse({
        ...body,
        simulation: { ...simulation, ...change },
      }).success
    ).toBe(false);
  }
  const input = {
    ...body,
    caseDefinition: {
      ...body.caseDefinition,
      steps: [
        {
          kind: "toolCall",
          id: "a",
          serverName: "MCPJam",
          toolName: "list",
          arguments: {},
        },
      ],
    },
  };
  expect(saveEvalJourneySchema.safeParse(input).success).toBe(true);
  expect(
    hostedSaveEvalJourneySchema.safeParse({ ...input, simulation }).success
  ).toBe(false);
});
