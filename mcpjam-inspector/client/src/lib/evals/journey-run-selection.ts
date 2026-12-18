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

export type JourneyRunAttempt = {
  environmentId: string;
  key: string;
  reviewed?: {
    planHash: string;
    inputHash: string;
    allowanceId: string;
    requestId: string;
    benchmark: boolean;
  };
};

const tabAttempts = new Map<string, JourneyRunAttempt | null>();

export function journeyRunAttemptScope(projectId: string, suiteId: string, caseId: string, revisionId: string) {
  return "journey-run:" + JSON.stringify([projectId, suiteId, caseId, revisionId]);
}

export function readJourneyRunAttempt(scope: string): JourneyRunAttempt | null {
  const fallback = tabAttempts.get(scope);
  if (fallback !== undefined) return fallback;
  try {
    const record = JSON.parse(sessionStorage.getItem(scope) ?? "null");
    return record && typeof record.environmentId === "string" && typeof record.key === "string"
      ? record
      : null;
  } catch {
    return null;
  }
}

export function saveJourneyRunAttempt(scope: string, attempt: JourneyRunAttempt | null) {
  try {
    if (attempt) sessionStorage.setItem(scope, JSON.stringify(attempt));
    else sessionStorage.removeItem(scope);
    tabAttempts.delete(scope);
  } catch {
    tabAttempts.set(scope, attempt);
  }
}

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
