import { getFunctionName } from "convex/server";
import { expect, it, vi } from "vitest";
import type { Revision } from "../authoring-api";
import { readPinSelection, updateTestCase } from "../journey-pin-api";

const v1 = {
  _id: "r1",
  scenarioId: "journey-1",
  journeyId: "goal-1",
  revision: 1,
  goalCompletion: { role: "required" },
  persona: { personaRefId: "persona-1", personaId: "jules", name: "Jules", role: "Planner", notes: "" },
  goal: { goal: "Find an accessible hotel" },
  content: {
    caseDefinition: {
      title: "Hotel search",
      steps: [{ id: "p1", kind: "prompt", prompt: "Find an accessible hotel" }],
    },
    userPlan: "",
    continueSimulation: false,
  },
} satisfies Revision;
const v2 = { ...v1, _id: "r2", revision: 2 } satisfies Revision;
const originalCase = {
  _id: "case-a",
  title: "A",
  testSuiteId: "benchmark-a",
  revisionNumber: 0,
};

it("reads the case revision and uses the explicitly chosen Journey revision for a separate write", async () => {
  const client = {
    query: vi.fn().mockResolvedValue(originalCase),
    mutation: vi.fn(),
  };

  const selection = await readPinSelection(
    client, "project", "benchmark-a", "case-a", v1,
  );

  expect(getFunctionName(client.query.mock.calls[0][0])).toBe("testSuites:getTestCase");
  expect(client.query.mock.calls[0][1]).toEqual({
    testCaseId: "case-a",
    includeRevisionNumber: true,
  });
  expect(client.query).toHaveBeenCalledTimes(1);
  expect(client.mutation).not.toHaveBeenCalled();
  expect(getFunctionName(updateTestCase)).toBe("testSuites:updateTestCase");
  expect(selection.adoption).toEqual({
    testCaseId: "case-a",
    adoptJourney: {
      revisionId: "r1",
      previous: null,
      expectedCaseRevisionNumber: 0,
    },
  });
});

it("retains the previous pin and case revision from the selected Benchmark alone", async () => {
  const client = {
    query: vi.fn()
      .mockResolvedValueOnce({
        ...originalCase,
        revisionNumber: 4,
        evalScenarioRevisionId: "r1",
      })
      .mockResolvedValueOnce(v1),
  };

  const selection = await readPinSelection(
    client, "project", "benchmark-a", "case-a", v2,
  );

  expect(getFunctionName(client.query.mock.calls[1][0])).toBe("testSuites:getEvalScenarioRevision");
  expect(client.query.mock.calls[1][1]).toEqual({
    projectId: "project",
    revisionId: "r1",
  });
  expect(selection).toEqual({
    previousRevision: 1,
    adoption: {
      testCaseId: "case-a",
      adoptJourney: {
        revisionId: "r2",
        previous: "r1",
        expectedCaseRevisionNumber: 4,
      },
    },
  });
});

it.each([
  [{ revisionNumber: undefined }, "This case is unavailable"],
  [{ testSuiteId: "benchmark-b" }, "This case is unavailable"],
  [{ lastSdkWriteAt: 0 }, "Automated reports update this case"],
  [{ caseKey: "external:report" }, "Automated reports update this case"],
  [
    { judgeConfigOverride: { goalCompletion: { enabled: false } } },
    "Enable the goal judge",
  ],
])("refuses an ineligible case before a write", async (override, message) => {
  const client = { query: vi.fn().mockResolvedValue({ ...originalCase, ...override }) };
  await expect(
    readPinSelection(client, "project", "benchmark-a", "case-a", v1),
  ).rejects.toThrow(message);
});

it("keeps a case already pinned to the chosen revision from creating another change", async () => {
  const client = {
    query: vi.fn().mockResolvedValue({
      ...originalCase,
      revisionNumber: 3,
      evalScenarioRevisionId: v1._id,
    }),
  };

  await expect(
    readPinSelection(client, "project", "benchmark-a", "case-a", v1),
  ).resolves.toEqual({ previousRevision: 1, adoption: null });
});

it.each([v2, { ...v1, scenarioId: "other" }])(
  "refuses a downgrade or a switch to a different Journey",
  async (previous) => {
    const client = {
      query: vi.fn()
        .mockResolvedValueOnce({
          ...originalCase,
          revisionNumber: 3,
          evalScenarioRevisionId: "previous",
        })
        .mockResolvedValueOnce(previous),
    };

    await expect(
      readPinSelection(client, "project", "benchmark-a", "case-a", v1),
    ).rejects.toThrow("earlier revision of this Journey");
  },
);
