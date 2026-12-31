import { useCallback } from "react";
import {
  runEventsConformanceApi,
  type ConformanceRunBudget,
} from "@/lib/apis/mcp-conformance-api";
import {
  suiteErrorMessage,
  verdictOf,
  type EventsSuiteState,
} from "./conformance-suite-state";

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
        const response = await runEventsConformanceApi(serverName, { ...options, ...runBudget() });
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
