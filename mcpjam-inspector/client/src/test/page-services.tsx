import type { ReactNode } from "react";
import {
  connectAuthChallenge,
  dismissAuthChallenge,
  useAuthChallengeCards,
  useAuthChallengeNoticeStore,
  useChatAuthChallengeCards,
} from "@/lib/auth-challenge-lifecycle";
import {
  ClientPageServicesProvider,
  type ClientPageServerRequests,
  type ClientPageServices,
  type ClientPageSkillRequests,
  type TelemetrySink,
} from "@/components/client-workspace/client-page-services";

const notProvided = () =>
  Promise.reject(new Error("This test provides no such request."));

type ServiceOverrides = Partial<
  Omit<
    ClientPageServices,
    "servers" | "skills" | "telemetry" | "live" | "askUser" | "signIn"
  >
> & {
  servers?: Partial<ClientPageServerRequests>;
  skills?: Partial<ClientPageSkillRequests>;
  telemetry?: Partial<TelemetrySink>;
  live?: Partial<ClientPageServices["live"]>;
  askUser?: Partial<ClientPageServices["askUser"]>;
  signIn?: Partial<ClientPageServices["signIn"]>;
};

const ignore = () => undefined;

/** Services made of a test's own fakes; anything it leaves out refuses. */
export function testPageServices({
  servers,
  skills,
  telemetry,
  live,
  askUser,
  signIn,
  ...rest
}: ServiceOverrides = {}): ClientPageServices {
  return {
    telemetry: {
      track: () => undefined,
      reportError: () => undefined,
      reportServerFailure: () => undefined,
      reportMessage: () => undefined,
      logIssue: () => undefined,
      ...telemetry,
    },
    notifyError: () => undefined,
    useFeatureFlag: () => false,
    authFetch: notProvided,
    servers: {
      listResources: notProvided,
      readResource: notProvided,
      listResourceTemplates: notProvided,
      listPrompts: notProvided,
      listPromptsForServers: notProvided,
      getPrompt: notProvided,
      callTool: notProvided,
      executeToolApi: notProvided,
      ...servers,
    },
    skills: {
      listSkills: notProvided,
      getSkill: notProvided,
      uploadSkillFolder: notProvided,
      listSkillFiles: notProvided,
      readSkillFile: notProvided,
      listServerSkills: notProvided,
      getServerSkill: notProvided,
      ...skills,
    },
    driveOwnedPluginMrtr: async (value) => value,
    isSigningOut: () => false,
    useCreditBalance: () => undefined,
    useProjectMemberRole: () => ({
      isAuthenticated: false,
      authLoading: false,
      canManageMembers: false,
      roleLoading: false,
    }),
    useServers: () => ({}),
    openBrowser: ignore,
    useDeviceEmulation: () => ({
      active: false,
      cspMode: "permissive",
      locale: "en-US",
      timeZone: "UTC",
      displayMode: "inline",
      capabilities: { hover: true, touch: false },
      safeAreaInsets: { top: 0, bottom: 0, left: 0, right: 0 },
      safeAreaPreset: "none",
      deviceType: "desktop",
    }),
    useHostContext: () => ({}),
    useAppDiagnostics: () => ({
      recordMount: ignore,
      setWidgetDebugInfo: ignore,
      setWidgetState: ignore,
      setWidgetGlobals: ignore,
      setWidgetCsp: ignore,
      setWidgetAppliedCsp: ignore,
      addCspViolation: ignore,
      clearCspViolations: ignore,
      setWidgetModelContext: ignore,
      setWidgetHtml: ignore,
      setSandboxApplied: ignore,
      appendLifecycle: ignore,
      addTrafficLog: ignore,
      appliedCsp: ignore,
    }),
    useAppDebugInfo: ignore,
    live: {
      useHarnessOutput: ignore,
      useAgentActivity: () => ({ activity: undefined, dropped: 0 }),
      useToolRunNotes: ignore,
      useEarlierRepliesNotSent: () => false,
      ...live,
    },
    askUser: {
      usePendingQuestion: () => null,
      useCallIsOurs: () => false,
      answer: () => false,
      wasAnsweredHere: () => false,
      ...askUser,
    },
    signIn: {
      useChatCards: () => [],
      useCards: () => [],
      useNotices: () => ({}),
      connect: async () => ({ kind: "refused" }),
      dismiss: ignore,
      usePresentAppChallenge: () => ignore,
      ...signIn,
    },
    useMrtrElicitation: () => ({
      rounds: [],
      responding: false,
      collection: null,
      connect: () => ignore,
      respond: async () => undefined,
      setCollection: ignore,
    }),
    useLiveChat: ignore,
    ...rest,
  };
}

/** A render `wrapper` that provides `testPageServices(overrides)`. */
export function withPageServices(overrides: ServiceOverrides = {}) {
  const services = testPageServices(overrides);
  return function PageServices({ children }: { children: ReactNode }) {
    return (
      <ClientPageServicesProvider value={services}>
        {children}
      </ClientPageServicesProvider>
    );
  };
}

/**
 * The Inspector's sign-in over the real challenge stores, for a test whose
 * other modules are mocked too far for `InspectorPageServices`.
 */
export const inspectorSignIn: Partial<ClientPageServices["signIn"]> = {
  useChatCards: useChatAuthChallengeCards,
  useCards: useAuthChallengeCards,
  useNotices: () => useAuthChallengeNoticeStore((state) => state.notices),
  connect: connectAuthChallenge,
  dismiss: dismissAuthChallenge,
};
