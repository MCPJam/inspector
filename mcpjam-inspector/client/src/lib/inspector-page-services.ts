import { track } from "@/lib/analytics";
import { reportCaught, reportPossiblyOurFailure } from "@/lib/error-reporting";
import { captureSentryMessage } from "@/lib/sentry-message";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { toast } from "@/lib/toast";
import { authFetch } from "@/lib/session-token";
import { listResources, readResource } from "@/lib/apis/mcp-resources-api";
import { listResourceTemplates } from "@/lib/apis/mcp-resource-templates-api";
import {
  getPrompt,
  listPrompts,
  listPromptsForServers,
} from "@/lib/apis/mcp-prompts-api";
import { callTool, executeToolApi } from "@/lib/apis/mcp-tools-api";
import {
  getSkill,
  listSkillFiles,
  listSkills,
  readSkillFile,
  uploadSkillFolder,
} from "@/lib/apis/mcp-skills-api";
import { getServerSkill, listServerSkills } from "@/lib/apis/server-skills-api";
import { driveOwnedPluginMrtr } from "@/lib/apis/owned-plugin-mrtr";
import { useCallback, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useConvexAuth } from "convex/react";
import { useSignOutStore } from "@/stores/sign-out-store";
import { useCreditBalance } from "@/hooks/useCreditBalance";
import { useProjectMembers } from "@/hooks/useProjects";
import { useAppsBridgeObservations } from "@/lib/server-canvas/use-apps-bridge-observations";
import { useAppActivityObservations } from "@/hooks/use-app-activity-capture";
import { logPluginExtensionIssue } from "@/lib/plugin-extension-logs";
import {
  useOptionalSharedAppState,
  useSharedAppState,
} from "@/state/app-state-context";
import { useBrowserWorkspaceStore } from "@/stores/browser-workspace-store";
import { useUIPlaygroundStore } from "@/stores/ui-playground-store";
import { useHostContextStore } from "@/stores/client-context-store";
import { useWidgetDebugStore } from "@/stores/widget-debug-store";
import { useTrafficLogStore } from "@/stores/traffic-log-store";
import { useHarnessLiveOutput } from "@/stores/harness-live-output-store";
import { useHarnessAgentActivity } from "@/stores/harness-agent-activity-store";
import { useToolRunNotes } from "@/stores/tool-notification-store";
import { useEarlierRepliesNotSent } from "@/stores/history-notice-store";
import { useMrtrElicitationStore } from "@/stores/mrtr-elicitation-store";
import {
  answerAskUserQuestion,
  useAskUserCallIsOurs,
  useAskUserPendingQuestion,
  wasAnsweredHere,
} from "@/lib/webmcp/ask-user-store";
import {
  connectAuthChallenge,
  dismissAuthChallenge,
  presentWidgetAuthChallenge,
  useAuthChallengeCards,
  useAuthChallengeNoticeStore,
  useChatAuthChallengeCards,
} from "@/lib/auth-challenge-lifecycle";
import { resolveScopeStepUpServer } from "@/lib/scope-step-up";
import type {
  AppCallChallenge,
  AppDiagnostics,
  ClientPageServices,
  DeviceEmulation,
  MrtrElicitation,
  ProjectMemberRole,
} from "@/components/client-workspace/client-page-services";

/** Convex auth, then the project's members once it says who's asking. */
function useProjectMemberRole(
  projectId: string | null,
  ask: boolean,
): ProjectMemberRole {
  const { isAuthenticated, isLoading: authLoading } = useConvexAuth();
  const { canManageMembers, isLoading: roleLoading } = useProjectMembers({
    isAuthenticated: isAuthenticated && ask,
    projectId,
  });
  return { isAuthenticated, authLoading, canManageMembers, roleLoading };
}

/** One empty map where no app state is mounted, so a read keeps its identity. */
const NO_SERVERS = {};

/** The Playground's emulated device, as its toolbar sets it. */
function useDeviceEmulation(): DeviceEmulation {
  return useUIPlaygroundStore(
    useShallow((s) => ({
      active: s.isPlaygroundActive,
      cspMode: s.mcpAppsCspMode,
      locale: s.globals.locale,
      timeZone: s.globals.timeZone,
      displayMode: s.displayMode,
      capabilities: s.capabilities,
      safeAreaInsets: s.safeAreaInsets,
      safeAreaPreset: s.safeAreaPreset,
      deviceType: s.deviceType,
    })),
  );
}

/**
 * The debug store the Playground's tools read, and the traffic log its Logs
 * panel reads. The server canvas's observed features and a signed-in chat's
 * App activity read the logged frames too.
 */
function useAppDiagnostics(): AppDiagnostics {
  const writes = useWidgetDebugStore(
    useShallow((s) => ({
      recordMount: s.recordMount,
      setWidgetDebugInfo: s.setWidgetDebugInfo,
      setWidgetState: s.setWidgetState,
      setWidgetGlobals: s.setWidgetGlobals,
      setWidgetCsp: s.setWidgetCsp,
      setWidgetAppliedCsp: s.setWidgetAppliedCsp,
      addCspViolation: s.addCspViolation,
      clearCspViolations: s.clearCspViolations,
      setWidgetModelContext: s.setWidgetModelContext,
      setWidgetHtml: s.setWidgetHtml,
      setSandboxApplied: s.setSandboxApplied,
      appendLifecycle: s.appendLifecycle,
    })),
  );
  const addTrafficLog = useAppActivityObservations(
    useAppsBridgeObservations(useTrafficLogStore((s) => s.addLog)),
  );
  return useMemo(
    () => ({
      ...writes,
      addTrafficLog,
      appliedCsp: (toolCallId, mountId) =>
        useWidgetDebugStore.getState().widgets.get(toolCallId)?.csp
          ?.appliedPoliciesByMount?.[String(mountId)],
    }),
    [writes, addTrafficLog],
  );
}

function useMrtrElicitation(): MrtrElicitation {
  return useMrtrElicitationStore(
    useShallow((s) => ({
      rounds: s.rounds,
      responding: s.responding,
      collection: s.collection,
      connect: s.connect,
      respond: s.respond,
      setCollection: s.setCollection,
    })),
  );
}

/** Resolves an App call's server from app state, as the chat resolves it. */
function usePresentAppChallenge() {
  const appState = useSharedAppState();
  return useCallback(
    ({ serverId, ...challenge }: AppCallChallenge) =>
      presentWidgetAuthChallenge({
        ...challenge,
        server: serverId
          ? resolveScopeStepUpServer(appState, { serverId })
          : undefined,
      }),
    [appState],
  );
}

/**
 * The services the Inspector's own pages provide: today's analytics and
 * error reporter as the telemetry sink, its toasts and PostHog flags, its
 * session-token and bearer `authFetch`, its API for the requests a page
 * makes of MCP servers, and the app-wide stores its chat session and
 * Playground panels keep, which those panels read too. The app's roots provide them
 * rather than the Playground alone, because whichever page loads the host
 * catalog first reports its degradation, so every page keeps sending the
 * events it sends today.
 */
export const INSPECTOR_PAGE_SERVICES: ClientPageServices = {
  // Each reporter is looked up when it reports, so replacing one (as a test
  // does) needs none of the others.
  telemetry: {
    track,
    reportError: (error, report) => reportCaught(error, report),
    reportServerFailure: (error, report) => {
      reportPossiblyOurFailure(error, report);
    },
    reportMessage: (message, report) => captureSentryMessage(message, report),
    logIssue: (issue) => logPluginExtensionIssue(issue),
  },
  notifyError: (message) => {
    toast.error(message);
  },
  useFeatureFlag: (flag) => useFeatureFlagEnabled(flag) === true,
  authFetch,
  servers: {
    listResources,
    readResource,
    listResourceTemplates,
    listPrompts,
    listPromptsForServers,
    getPrompt,
    callTool,
    executeToolApi,
  },
  skills: {
    listSkills,
    getSkill,
    uploadSkillFolder,
    listSkillFiles,
    readSkillFile,
    listServerSkills,
    getServerSkill,
  },
  driveOwnedPluginMrtr,
  isSigningOut: () => useSignOutStore.getState().isSigningOut,
  // Guests have a balance too: the composer budgets their voice input.
  useCreditBalance: () => useCreditBalance({ includeGuests: true }).balance,
  useProjectMemberRole,
  useServers: () => useOptionalSharedAppState()?.servers ?? NO_SERVERS,
  openBrowser: (conversationId) =>
    useBrowserWorkspaceStore.getState().openBrowser(conversationId),
  useDeviceEmulation,
  // The Clients tab's unsaved edits, which the Playground previews.
  useHostContext: () => useHostContextStore((s) => s.draftHostContext),
  useAppDiagnostics,
  useAppDebugInfo: (toolCallId) =>
    useWidgetDebugStore((s) =>
      toolCallId ? s.widgets.get(toolCallId) : undefined,
    ),
  live: {
    useHarnessOutput: useHarnessLiveOutput,
    useAgentActivity: useHarnessAgentActivity,
    useToolRunNotes,
    useEarlierRepliesNotSent,
  },
  askUser: {
    usePendingQuestion: useAskUserPendingQuestion,
    useCallIsOurs: useAskUserCallIsOurs,
    answer: answerAskUserQuestion,
    wasAnsweredHere,
  },
  signIn: {
    useChatCards: useChatAuthChallengeCards,
    useCards: useAuthChallengeCards,
    useNotices: () => useAuthChallengeNoticeStore((s) => s.notices),
    connect: connectAuthChallenge,
    dismiss: dismissAuthChallenge,
    usePresentAppChallenge,
  },
  useMrtrElicitation,
  // The Playground draws its live chat itself; a page that hosts one adds it.
  useLiveChat: () => undefined,
};
