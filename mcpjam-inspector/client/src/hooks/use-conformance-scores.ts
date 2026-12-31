import { useMemo } from "react";
import {
  pooledConformanceScore,
  scoreFromAppsResult,
  scoreFromEventsResult,
  scoreFromOAuthResult,
  scoreFromProtocolResult,
  scoreFromTasksResult,
  type ConformanceScore,
} from "@mcpjam/sdk/browser";
import type {
  AppsSuiteState,
  EventsSuiteState,
  OAuthSuiteState,
  ProtocolSuiteState,
  TasksSuiteState,
} from "./conformance-suite-state";

/** Each suite's score in a run, and the score of the whole run. */
export function useConformanceScores({
  protocol,
  apps,
  tasks,
  events,
  oauth,
  oauthUnscored,
}: {
  protocol: ProtocolSuiteState;
  apps: AppsSuiteState;
  tasks: TasksSuiteState;
  events: EventsSuiteState;
  oauth: OAuthSuiteState;
  oauthUnscored: readonly string[];
}) {
  // Pool counts across suites rather than averaging their percentages.
  const protocolScore = useMemo(
    () =>
      protocol.result ? scoreFromProtocolResult(protocol.result) : undefined,
    [protocol.result],
  );
  const appsScore = useMemo(
    () => (apps.result ? scoreFromAppsResult(apps.result) : undefined),
    [apps.result],
  );
  const tasksScore = useMemo(
    () => (tasks.result ? scoreFromTasksResult(tasks.result) : undefined),
    [tasks.result],
  );
  const eventsScore = useMemo(
    () => (events.result ? scoreFromEventsResult(events.result) : undefined),
    [events.result],
  );
  const oauthScore = useMemo(
    () =>
      oauth.result
        ? scoreFromOAuthResult(oauth.result, {
            unscoredCheckIds: oauthUnscored,
          })
        : undefined,
    [oauth.result, oauthUnscored],
  );
  const pooledScore = useMemo(() => {
    const parts = [protocolScore, appsScore, tasksScore, eventsScore, oauthScore].filter(
      (part): part is ConformanceScore => part !== undefined,
    );
    const incomplete = [protocol, apps, tasks, events, oauth].some((suite) => suite.verdict === "incomplete" && !suite.result);
    if (!parts.length && !incomplete) return undefined;
    const pooled = pooledConformanceScore(parts);
    return incomplete && pooled.outcome !== "failed" ? { ...pooled, outcome: "incomplete" as const } : pooled;
  }, [protocolScore, appsScore, tasksScore, eventsScore, oauthScore, protocol, apps, tasks, events, oauth]);
  return { protocolScore, appsScore, tasksScore, eventsScore, oauthScore, pooledScore };
}
