import { useCallback, type Dispatch, type SetStateAction } from "react";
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

function interruptedResult(
  state: EventsSuiteState,
  request: EventsRunRequest | undefined,
  target: string,
  durationMs: number,
  cause: "deadline" | "stream",
) {
  const profiles = { beta: BETA_PROFILE_ID, chatgpt: CHATGPT_PROFILE_ID, draft: DRAFT_PROFILE_ID };
  return interruptedEventsResult({
    partial: state.result,
    startedIds: state.startedIds ?? new Set(),
    triggers: state.triggers,
    target,
    profile: profiles[request?.profile ?? "draft"],
    checkIds: request?.checkIds ?? [],
    durationMs,
    timedOut: cause === "deadline",
    streamFailed: cause === "stream",
  });
}

export function expireEvents(
  state: EventsSuiteState,
  request: EventsRunRequest | undefined,
  target: string,
  seconds: number,
): EventsSuiteState {
  if (state.status !== "running") return state;
  const result = interruptedResult(state, request, target, seconds * 1000, "deadline");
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
  setEvents: Dispatch<SetStateAction<EventsSuiteState>>;
}) {
  return useCallback(
    async (
      runToken: number,
      serverName: string,
      options: Parameters<typeof runEventsConformanceApi>[1],
    ) => {
      if (!isRunActive(runToken, serverName)) return;
      const start = Date.now();
      setEvents({ status: "running" });
      try {
        const response = await runEventsConformanceApi(serverName, {
          ...options,
          ...runBudget(),
          onCheckStart: (id) => {
            if (!isRunActive(runToken, serverName)) return;
            setEvents((state) => ({ ...state, startedIds: new Set(state.startedIds).add(id) }));
          },
          onTriggerUpdate: (triggers) => {
            if (!isRunActive(runToken, serverName)) return;
            setEvents((state) => ({ ...state, triggers }));
          },
          onCheckComplete: (result) => {
            if (!isRunActive(runToken, serverName)) return;
            setEvents((state) => ({ ...state, result }));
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
        const error = suiteErrorMessage(err);
        const durationMs = Math.max(0, Date.now() - start);
        setEvents((state) => {
          if (state.status !== "running") return state;
          if (!state.result && !state.startedIds?.size && !state.triggers?.length)
            return { status: "error", error };
          // The server may have fired a trigger. Keep its evidence without replaying it.
          const result = interruptedResult(state, options, serverName, durationMs, "stream");
          return { status: "error", error, verdict: "incomplete", result };
        });
      }
    },
    [isRunActive, runBudget, setEvents],
  );
}
