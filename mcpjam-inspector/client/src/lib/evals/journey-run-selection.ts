export type JourneyRunSelection = {
  suiteId: string;
  environmentId: string;
  caseIds: [string];
  iterationOverride: 1;
  scenarioSelection: {
    runner: "scripted-v1";
    pins: [{ testCaseId: string; evalScenarioRevisionId: string }];
  };
};

export type JourneyCapability = {
  available: true;
  goalCompletion: { role: "required" | "advisory"; threshold: number };
} & (
  | { mockId: string; mockVersion: number }
  | { reference: { serverId: string; version: string } }
);

export function journeyRunSelection(
  suiteId: string,
  environmentId: string,
  caseId: string,
  revisionId: string,
): JourneyRunSelection {
  return {
    suiteId,
    environmentId,
    caseIds: [caseId],
    iterationOverride: 1,
    scenarioSelection: {
      runner: "scripted-v1",
      pins: [{ testCaseId: caseId, evalScenarioRevisionId: revisionId }],
    },
  };
}
