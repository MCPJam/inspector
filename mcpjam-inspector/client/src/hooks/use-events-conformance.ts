import { useCallback } from "react";
import {
  BETA_PROFILE_ID,
  CHATGPT_PROFILE_ID,
  DRAFT_PROFILE_ID,
  interruptedEventsResult,
} from "@mcpjam/sdk/browser";
import {
  runEventsConformanceApi,
  type ConformanceRunBudget,
  type EventsRunRequest,
} from "@/lib/apis/mcp-conformance-api";
import {
  suiteErrorMessage,
  verdictOf,
  type EventsSuiteState,
} from "./conformance-suite-state";

/** Preserve streamed checks even when the browser aborts before the response. */
export function expireEvents(
  state: EventsSuiteState,
  request: EventsRunRequest | undefined,
  target: string,
  seconds: number,
): EventsSuiteState {
  if (state.status !== "running") return state;
  const profiles = { beta: BETA_PROFILE_ID, chatgpt: CHATGPT_PROFILE_ID, draft: DRAFT_PROFILE_ID };
  const result = interruptedEventsResult({
    partial: state.result,
    target,
    profile: profiles[request?.profile ?? "draft"],
    checkIds: request?.checkIds ?? [],
    durationMs: seconds * 1000,
    timedOut: true,
  });
  return { status: "done", result, verdict: "incomplete" };
}

/** Runs the Events suite as one part of a conformance run. */
export function useEventsConformance({
  isRunActive,
  runBudget,
  setEvents,
}: {
  isRunActive: (token: number, name: string) => boolean;
  runBudget: () => ConformanceRunBudget;
  setEvents: (state: EventsSuiteState) => void;
}) {
  return useCallback(
    async (
      runToken: number,
      serverName: string,
      options: Parameters<typeof runEventsConformanceApi>[1],
    ) => {
      if (!isRunActive(runToken, serverName)) return;
      setEvents({ status: "running" });
      try {
        const response = await runEventsConformanceApi(serverName, {
          ...options,
          ...runBudget(),
          onCheckComplete: (result) => {
            if (isRunActive(runToken, serverName)) setEvents({ status: "running", result });
          },
        });
        if (!isRunActive(runToken, serverName)) return;
        // Hosted answers with a run of its own, which its page follows.
        if (!("result" in response))
          throw new Error(
            "The Events checks returned no results. Run them again.",
          );
        const { result } = response;
        setEvents({ status: "done", result, verdict: verdictOf(result) });
      } catch (err) {
        if (!isRunActive(runToken, serverName)) return;
        setEvents({ status: "error", error: suiteErrorMessage(err) });
      }
    },
    [isRunActive, runBudget, setEvents],
  );
}
