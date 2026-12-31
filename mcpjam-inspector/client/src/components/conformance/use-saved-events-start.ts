/** The Events part of a run that starts from the picks saved with a server. */
import type { ServerWithName } from "@/hooks/use-app-state";
import {
  isHttpServer,
  isSelected,
  runnableSelection,
  type ConformanceSelection,
  type ProtocolVersionPin,
} from "@/hooks/conformance-suite-state";
import type { ConformanceDefaults } from "@/hooks/use-conformance-server-data";
import type { BrowserSuite, EventsStart } from "@/lib/apis/mcp-conformance-api";
import { isHostedMode } from "@/lib/apis/mode-client";
import { withoutTaskAnswersCheck } from "@/shared/conformance-settings";
import {
  useEventsConformanceEnabled,
  useEventsPushAndShouldsEnabled,
  useTasksUpdateCheckEnabled,
} from "./conformance-catalogs";
import { canDiscoverPushDefaults, discoverEvents } from "./events-defaults";
import { savedEventsRequest, useHostedEventsLaunch } from "./events-request";

/** The suites besides Events that have a check to run on a version. */
export function useOtherSuites(servers: ServerWithName[] | undefined) {
  const tasksUpdateCheckEnabled = useTasksUpdateCheckEnabled();
  return (
    serverName: string,
    selection: ConformanceSelection,
    version: ProtocolVersionPin,
  ): BrowserSuite[] => {
    const target = servers?.find((offered) => offered.name === serverName);
    const hasHttpSuites = !target || isHttpServer(target);
    const checks = runnableSelection(
      tasksUpdateCheckEnabled ? selection : withoutTaskAnswersCheck(selection),
      version,
    );
    return [
      ...(hasHttpSuites && isSelected(checks?.protocol)
        ? (["protocol"] as const)
        : []),
      ...(isSelected(checks?.apps) ? (["apps"] as const) : []),
      ...(isSelected(checks?.tasks) ? (["tasks"] as const) : []),
      ...(hasHttpSuites && checks?.oauth !== false
        ? (["oauth"] as const)
        : []),
    ];
  };
}

export function useSavedEventsStart(
  projectId: string | null | undefined,
  otherSuitesFor: ReturnType<typeof useOtherSuites>,
) {
  const enabled = useEventsConformanceEnabled();
  const pushAndShoulds = useEventsPushAndShouldsEnabled();
  const launch = useHostedEventsLaunch();
  return async ({
    serverName,
    version,
    defaults,
    runTimeoutSeconds,
    last,
  }: {
    serverName: string;
    version: ProtocolVersionPin;
    defaults: ConformanceDefaults;
    runTimeoutSeconds?: number;
    /** What this page last sent for the server. */
    last?: EventsStart;
  }): Promise<EventsStart | undefined> => {
    if (!enabled) return undefined;
    // The last run here may hold what is not saved, such as a POST trigger.
    if (last && "checkIds" in last) return { ...last, runTimeoutSeconds };
    const input = defaults.inputs.eventsInput;
    const discover =
      !input?.checkInputs &&
      canDiscoverPushDefaults(isHostedMode(), pushAndShoulds);
    let discovered: Awaited<ReturnType<typeof discoverEvents>>;
    if (discover) {
      try {
        discovered = await discoverEvents(
          serverName,
          version === "auto" ? undefined : version,
        );
      } catch {
        // Without confirmed Push support, skip Events and run the other suites.
        return undefined;
      }
    }
    const request = savedEventsRequest({
      projectId,
      serverName,
      input,
      discovered,
      posts: defaults.eventPosts,
      pushAndShoulds,
    });
    if (!request) return;
    if (!isHostedMode()) return { ...request, runTimeoutSeconds };
    return launch(serverName, request, {
      ...(version === "auto" ? {} : { protocolVersion: version }),
      otherSuites: otherSuitesFor(serverName, defaults.selection, version),
      runTimeoutSeconds,
    });
  };
}
