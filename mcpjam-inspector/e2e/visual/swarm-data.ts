import type {
  JourneyRun,
  JourneySessionRow,
  SwarmOverview,
} from "../../client/src/lib/swarm-api";
import type { SessionHistoricalHostConfig } from "../../client/src/hooks/useSharedChatThreads";
import type { UsageBreakdown } from "../../client/src/hooks/useUsageInsights";
import { FIXED_TIME, PROJECT_ID } from "./app-data";
import { memberFixture } from "./product-data";
import type { AppFixture } from "./app-network";

const personaId = "11111111111111111111111111111111";
const journeyId = "22222222222222222222222222222222";
const hostId = "33333333333333333333333333333333";
const runId = "44444444444444444444444444444444";
export const SWARM_FIXTURE_GOAL =
  "Check the weather and recommend whether to bring a jacket.";
const overview: SwarmOverview = {
  runs: [
    {
      runId,
      journeyRefId: journeyId,
      journeyName: "Plan a weather-safe walk",
      journeyArchived: false,
      personaName: "Weekend traveler",
      serverNames: ["Weather Tools"],
      createdAt: FIXED_TIME - 3600000,
      status: "completed",
      summary: { total: 3, succeeded: 3, failed: 0, rateLimited: 0 },
      goalScoreSummary: {
        gradedCount: 3,
        passedCount: 2,
        avgScore: 2 / 3,
        pendingCount: 0,
        failedCount: 0,
      },
      findings: [
        {
          criterionId: "city-check",
          label: "Clarify an unknown city",
          kind: "toolCalledAtLeastOnce",
          failCount: 1,
          pendingCount: 0,
          failedGradingCount: 0,
          sessionsGraded: 3,
          runStreak: 1,
        },
      ],
      targets: [
        { hostName: "Weather assistant", modelId: "openai/gpt-4o-mini" },
      ],
    },
  ],
  // A run with no swarm run id is a swarm run of its own.
  swarmRuns: [
    {
      swarmRunId: runId,
      swarmId: null,
      swarmName: null,
      state: "complete",
      settled: true,
      runIds: [runId],
      createdAt: FIXED_TIME - 3600000,
    },
  ],
  runsConsidered: 1,
  goalCompletion: {
    gradedCount: 3,
    passedCount: 2,
    passRate: 2 / 3,
    runsWithGrades: 1,
    trend: [],
  },
};
const run: JourneyRun = {
  _id: runId,
  status: "completed",
  summary: overview.runs[0].summary,
  hostSummaries: [{ hostId, ...overview.runs[0].summary }],
  snapshot: {
    hosts: [
      { hostId, hostName: "Weather assistant", modelId: "openai/gpt-4o-mini" },
    ],
    sessionsPerTarget: 3,
  },
  goalScoreSummary: overview.runs[0].goalScoreSummary,
  createdAt: FIXED_TIME - 3600000,
};
const sessions: JourneySessionRow[] = [
  "Is it warm enough for a walk in San Francisco?",
  "Will I need a jacket in Seattle?",
  "What is the weather in an unknown city?",
].map((firstMessagePreview, index) => ({
  id: `visual-swarm-session-${index}`,
  chatSessionId: `synthetic-weather-${index}`,
  projectId: PROJECT_ID,
  hostId,
  personaRefId: personaId,
  journeyRunId: runId,
  journeyRefId: journeyId,
  status: "completed",
  modelId: "openai/gpt-4o-mini",
  startedAt: FIXED_TIME - 3600000 + index * 60000,
  messageCount: 4,
  firstMessagePreview,
  personaLabel: "Weekend traveler",
  synthetic: true,
  criteria: {
    status: "completed",
    generation: 1,
    results: [{ criterionId: "city-check", passed: index !== 2 }],
  },
}));
const selectedSession = sessions[2];
const transcriptPath = "/fixtures/swarm-weather-transcript";
const usageBreakdown: UsageBreakdown = {
  themes: [],
  userBreakdown: [],
  deviceBreakdown: [],
  languageBreakdown: [],
  modelBreakdown: [],
  outcomeBreakdown: [],
  frictionBreakdown: [],
  behaviorTagBreakdown: [],
  goalFacets: [],
  labeledOutcomeCount: 3,
  outcomeFeedbackCalibration: [],
  totalSessions: 3,
  sankey: {
    nodes: (
      [
        ["goal", journeyId, "Plan a weather-safe walk", 3],
        ["behavior", "weather", "Looked up the forecast", 3],
        ["outcome", "resolved", "Goal reached", 2],
        ["outcome", "unresolved", "Goal missed", 1],
        ["sentiment", "positive", "Pleased", 2],
        ["sentiment", "negative", "Frustrated", 1],
      ] as const
    ).map(([stage, key, label, count]) => ({
      id: `${stage}:${key}`,
      stage,
      key,
      label,
      count,
      clickable: true,
    })),
    links: [
      { source: `goal:${journeyId}`, target: "behavior:weather", count: 3 },
      { source: "behavior:weather", target: "outcome:resolved", count: 2 },
      { source: "behavior:weather", target: "outcome:unresolved", count: 1 },
      { source: "outcome:resolved", target: "sentiment:positive", count: 2 },
      { source: "outcome:unresolved", target: "sentiment:negative", count: 1 },
    ],
    foldedGoalCount: 0,
  },
};
export const swarmFixture: AppFixture = {
  ...memberFixture,
  responses: {
    ...memberFixture.responses,
    "/api/web/flags": { flags: {} },
    [transcriptPath]: [
      { role: "user", content: selectedSession.firstMessagePreview },
      { role: "assistant", content: "Which city should I look up?" },
    ],
  },
  queries: {
    ...memberFixture.queries,
    "projects:getProjectMembers": [
      { email: "visual@example.invalid", role: "admin", isPending: false },
    ],
    "journeyRuns:getSwarmSessionMetrics": {
      sessionCount: 3,
      analyzedCount: 3,
      truncated: false,
      toolCallCount: 3,
      toolErrorCount: 1,
      toolErrorRate: 1 / 3,
      sessionsWithToolErrors: 1,
      topFailingTool: { toolName: "get_weather", errorCount: 1 },
      avgToolCallsPerSession: 1,
      latencyP50Ms: 1200,
      latencyP95Ms: 2400,
      avgTokensPerSession: 600,
      tokenSampleCount: 3,
      trend: [],
    },
    "personas:listPersonas": [
      {
        _id: personaId,
        personaId: "weekend-traveler",
        name: "Weekend traveler",
        role: "Traveler planning outdoor activities",
        notes:
          "Wants practical weather advice and clear handling of unfamiliar cities.",
        avatarShape: 1,
        avatarPalette: 2,
      },
    ],
    "personas:getPersonaTrackRecord": {
      runCount: 1,
      sessionCount: 3,
      goalScore: { gradedCount: 3, passedCount: 2, avgScore: 2 / 3 },
    },
    "journeys:listJourneysByPersona": [
      {
        _id: journeyId,
        personaRefId: personaId,
        name: "Plan a weather-safe walk",
        goal: SWARM_FIXTURE_GOAL,
        hostIds: [hostId],
        config: { sessionsPerTarget: 3, maxTurns: 8 },
      },
    ],
    "hosts:listHosts": [
      {
        hostId,
        name: "Weather assistant",
        modelId: "openai/gpt-4o-mini",
        serverCount: 1,
      },
    ],
    "journeyRuns:listRunningPersonaRefIds": [],
    "journeyRuns:getJourneyRun": {
      ...run,
      snapshot: { ...run.snapshot, goal: SWARM_FIXTURE_GOAL },
    },
    "journeyRuns:getSwarmOverview": overview,
    "chatSessionStageDerivation:getSwarmRunStageFunnel": null,
    "swarmWaveInsights:getJourneyRunInsightsEnvelope": null,
    "chatSessions:getSwarmUsageBreakdown": usageBreakdown,
    "chatSessions:getSession": {
      ...selectedSession,
      _id: selectedSession.id,
      sourceType: "swarm",
      lastActivityAt: selectedSession.startedAt + 1000,
      messageCount: 2,
      messagesBlobUrl: transcriptPath,
      runAttemptStatus: "succeeded",
      goalScore: {
        status: "completed",
        score: 0.3,
        passed: false,
        reason: "The session ended before a weather recommendation was given.",
      },
    },
    "chatSessions:getSessionHistoricalHostConfig": {
      hostConfigId: "visual-weather-host-config",
      hostStyle: "chatgpt",
      modelId: "openai/gpt-4o-mini",
      systemPrompt: "Help travelers check the weather.",
      temperature: 0,
      requireToolApproval: false,
      serverIds: [],
      optionalServerIds: [],
      serverCount: 0,
      currentHostName: "Weather assistant",
    } satisfies SessionHistoricalHostConfig,
    "chatSessions:getWidgetSnapshots": [],
    "chatSessions:getSessionTurnTraces": [],
    "sessionScores:listBySession": [],
    "chatSessions:getBrowserArtifacts": {
      widgetRenderObservations: [],
      browserInteractionSteps: [],
      videoUrl: null,
    },
    "swarmJudge:getSwarmSessionJudgeEligibility": {
      eligible: false,
      automaticPolicy: "disabled",
    },
    "serverAttachments:listServerAttachments": [],
    "journeyRuns:listJourneyRuns": {
      page: [run],
      isDone: true,
      continueCursor: "",
    },
    "journeys:getJourneyRollup": {
      journeyRefId: journeyId,
      runCount: 1,
      hosts: run.hostSummaries,
    },
    "journeyRuns:listSessionsByProject": {
      page: sessions,
      isDone: true,
      continueCursor: "",
    },
  },
};
