import type { ReactNode } from "react";
import type { UIMessage } from "ai";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScenarioChatPage } from "../ScenarioChatPage";
import { scenarioIntroDismissedStorageKey } from "../useScenarioHostIntroGate";
import { studyFlagStorageKey } from "../study-frame-page";
import {
  clearScenarioSession,
  writeScenarioSession,
  type ScenarioSession,
} from "@/lib/scenario-session";
import { clearHostedOAuthResumeMarker } from "@/lib/hosted-oauth-resume";
import { CLIENT_APP_PAGE_STAMP } from "@/lib/client-page-stamp";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";
import { AppStateProvider } from "@/state/app-state-context";
import type { AppState } from "@/state/app-types";
import {
  PLAYGROUND_TOOL_NAMES,
  PRODUCT_CHROME_NAMES,
} from "@/shared/playground-tool-names";

// The study-frame test's doubles, with both switches under the test's
// control and the tester's chat faked where it meets the chat runtime.
const {
  flags,
  chat,
  mockConvexAuthState,
  mockWorkOsAuthState,
  mockGetAccessToken,
  mockValidateHostedServer,
  mockCheckHostedServerOAuthRequirement,
  mockPlaygroundChat,
  mockInitiateOAuth,
} = vi.hoisted(() => ({
  flags: {
    studyFrame: true as boolean | undefined,
    clientPage: true as boolean | undefined,
  },
  chat: {
    messages: [] as unknown[],
    turns: [] as Array<{ promptIndex: number; turnId: string }>,
    options: undefined as
      | undefined
      | { onError?: (error: Error) => void; selectedServers: string[] },
    sendMessage: vi.fn(async () => true),
  },
  mockConvexAuthState: { isAuthenticated: true, isLoading: false },
  mockWorkOsAuthState: {
    user: { id: "user_123" } as { id: string } | null,
    isLoading: false,
  },
  mockGetAccessToken: vi.fn(),
  mockValidateHostedServer: vi.fn(),
  mockCheckHostedServerOAuthRequirement: vi.fn(),
  mockPlaygroundChat: vi.fn(),
  mockInitiateOAuth: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({ mutation: vi.fn().mockResolvedValue({ ok: true }) }),
  useConvexAuth: () => mockConvexAuthState,
  useMutation: () => vi.fn().mockResolvedValue({ status: "ok" }),
  useQuery: () => undefined,
  // Each soft query, still loading.
  useQueries: () => ({}),
  useAction: () => vi.fn(),
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({
    getAccessToken: mockGetAccessToken,
    signIn: vi.fn(),
    signUp: vi.fn(),
    signOut: vi.fn(),
    user: mockWorkOsAuthState.user,
    isLoading: mockWorkOsAuthState.isLoading,
  }),
}));

vi.mock("@/hooks/hosted/use-hosted-api-context", () => ({
  useApiContext: vi.fn(),
}));

vi.mock("@/lib/session-token", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session-token")>()),
  authFetch: vi.fn(),
  getSessionToken: vi.fn(async () => undefined),
}));

vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({ capture: vi.fn() }),
  useFeatureFlagEnabled: (key: string) =>
    key === "study-frame"
      ? flags.studyFrame
      : key === "client-page-user-testing"
        ? flags.clientPage
        : undefined,
  useFeatureFlagVariantKey: () => undefined,
}));

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

vi.mock("@/lib/apis/web/servers-api", () => ({
  validateHostedServer: mockValidateHostedServer,
  checkHostedServerOAuthRequirement: mockCheckHostedServerOAuthRequirement,
}));

vi.mock("@/components/hosted/ScenarioPlaygroundChat", () => ({
  ScenarioPlaygroundChat: (props: unknown) => {
    mockPlaygroundChat(props);
    return <div data-testid="scenario-chat-tab" />;
  },
}));

vi.mock("@/lib/oauth/mcp-oauth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/oauth/mcp-oauth")>()),
  getStoredTokens: () => null,
  initiateOAuth: mockInitiateOAuth,
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/hooks/use-chat-session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-chat-session")>()),
  useChatSession: (options: NonNullable<typeof chat.options>) => {
    chat.options = options;
    return {
      chatSessionId: "chat-1",
      messages: chat.messages,
      status: "ready",
      error: undefined,
      pendingElicitations: [],
      sendMessage: chat.sendMessage,
      stop: vi.fn(),
      respondToElicitation: vi.fn(),
      addToolApprovalResponse: vi.fn(),
      submitBlocked: false,
      isStreaming: false,
      toolsMetadata: {},
      toolServerMap: {},
      liveTraceEnvelope: { turns: chat.turns },
    };
  },
}));

type Server = ScenarioSession["payload"]["servers"][number];

const toolServer: Server = {
  serverId: "srv_tool",
  serverName: "tool",
  useOAuth: false,
  serverUrl: "https://mcp.example.com/sse",
  clientId: null,
  oauthScopes: null,
};

const oauthServer: Server = {
  serverId: "srv_asana",
  serverName: "asana",
  useOAuth: true,
  serverUrl: "https://mcp.asana.com/sse",
  clientId: null,
  oauthScopes: null,
};

function writeStudy({
  servers = [toolServer],
  payload,
}: {
  servers?: Server[];
  payload?: Partial<ScenarioSession["payload"]>;
} = {}) {
  writeScenarioSession({
    scenarioId: "sbx_page",
    accessVersion: 1,
    payload: {
      projectId: "ws_1",
      scenarioId: "sbx_page",
      name: "Page Scenario",
      hostStyle: "chatgpt",
      mode: "anyone_with_link",
      allowGuestAccess: true,
      viewerIsProjectMember: false,
      systemPrompt: "You are helpful.",
      modelId: "openai/gpt-5-mini",
      temperature: 0.7,
      requireToolApproval: false,
      servers,
      ...payload,
    },
  });
}

const consentAlreadyGiven = () =>
  sessionStorage.setItem(scenarioIntroDismissedStorageKey("sbx_page"), "1");

// The app's own state, around the study page as the app mounts it.
const APP_STATE: AppState = {
  projects: {},
  activeProjectId: "none",
  servers: {},
  selectedServer: "none",
  selectedMultipleServers: [],
  isMultiSelectMode: false,
};

function inApp(page: ReactNode) {
  return (
    <AppStateProvider appState={APP_STATE}>
      <PreferencesStoreProvider themeMode="light" themePreset="default">
        {page}
      </PreferencesStoreProvider>
    </AppStateProvider>
  );
}

function renderPage(page: ReactNode = <ScenarioChatPage />) {
  return render(inApp(page));
}

const clientPage = () => document.querySelector("[data-client-page]");
const conversation = () => screen.getByRole("region", { name: "Conversation" });

const reply: UIMessage[] = [
  { id: "u1", role: "user", parts: [{ type: "text", text: "Plan a trip" }] },
  {
    id: "a1",
    role: "assistant",
    parts: [{ type: "text", text: "Lisbon is sunny this weekend." }],
  },
];

describe("ScenarioChatPage with the client page", () => {
  beforeEach(() => {
    flags.studyFrame = true;
    flags.clientPage = true;
    chat.messages = [];
    chat.turns = [];
    chat.options = undefined;
    chat.sendMessage.mockClear();
    clearScenarioSession();
    clearHostedOAuthResumeMarker();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState({}, "", "/");
    mockGetAccessToken.mockReset().mockResolvedValue("workos-token");
    mockValidateHostedServer
      .mockReset()
      .mockResolvedValue({
        success: true,
        status: "connected",
        initInfo: null,
      });
    mockCheckHostedServerOAuthRequirement.mockReset().mockResolvedValue({
      useOAuth: true,
      requiresAuthorization: false,
      effectiveAuthMethod: "discover",
      serverUrl: null,
    });
    mockPlaygroundChat.mockReset();
    mockInitiateOAuth.mockReset().mockResolvedValue({ success: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("mounts the client page in the stage once consent is given, and not before", async () => {
    writeStudy();
    renderPage();

    expect(
      await within(screen.getByRole("main")).findByRole("heading", {
        name: "This session will be recorded",
      }),
    ).toBeInTheDocument();
    expect(clientPage()).toBeNull();
    expect(chat.options).toBeUndefined();

    await userEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(
      await within(screen.getByRole("main")).findByRole("region", {
        name: "Conversation",
      }),
    ).toBeInTheDocument();
    // The study's own chat, run with its model and its servers.
    expect(chat.options).toMatchObject({
      selectedServers: ["tool"],
      executionConfig: { modelId: "openai/gpt-5-mini" },
      hostedContext: {
        scenarioId: "sbx_page",
        selectedServerIds: ["srv_tool"],
      },
    });
    expect(mockPlaygroundChat).not.toHaveBeenCalled();
    expect(
      sessionStorage.getItem(
        studyFlagStorageKey("client-page-user-testing", "sbx_page"),
      ),
    ).toBe("1");
  });

  it("shows only the client and the study around it, even with no optional context", async () => {
    consentAlreadyGiven();
    // No tasks, rating, client override or MCP profile on this study.
    writeStudy({ servers: [] });
    chat.messages = reply;
    renderPage();

    expect(
      await screen.findByText("Lisbon is sunny this weekend."),
    ).toBeInTheDocument();
    expect(clientPage()).not.toBeNull();
    for (const { role, name } of [
      ...Object.values(PLAYGROUND_TOOL_NAMES).flat(),
      ...PRODUCT_CHROME_NAMES,
    ]) {
      const found = role
        ? screen.queryAllByRole(role, { name, hidden: true })
        : screen.queryAllByText(name);
      expect(found, `${role ?? "text"} ${String(name)}`).toEqual([]);
    }
    expect(mockPlaygroundChat).not.toHaveBeenCalled();
  });

  it("sends through the study's chat and puts the rating under each reply", async () => {
    consentAlreadyGiven();
    writeStudy({
      payload: {
        chatUi: {
          surfaces: {
            perTurnFeedback: {
              enabled: true,
              style: "thumbs",
              prompt: "Was this reply useful?",
            },
          },
        },
      },
    });
    chat.messages = reply;
    chat.turns = [{ promptIndex: 0, turnId: "turn-1" }];
    renderPage();

    const answer = await screen.findByText("Lisbon is sunny this weekend.");
    expect(answer.closest("[data-client-page]")).not.toBeNull();
    expect(
      await within(conversation()).findByText("Was this reply useful?"),
    ).toBeInTheDocument();

    const composer = within(conversation()).getByPlaceholderText("Message…");
    await userEvent.type(composer, "And Porto?{Enter}");
    await waitFor(() =>
      expect(chat.sendMessage).toHaveBeenCalledWith({
        text: "And Porto?",
        widgetModelContext: [],
      }),
    );
  });

  it("asks for a sign-in a server needs mid-session in the conversation, which stays", async () => {
    consentAlreadyGiven();
    writeStudy({ servers: [oauthServer] });
    chat.messages = reply;
    renderPage();
    expect(
      await screen.findByText("Lisbon is sunny this weekend."),
    ).toBeInTheDocument();

    await act(async () =>
      chat.options?.onError?.(
        new Error(
          JSON.stringify({
            error: "asana requires OAuth authentication",
            details: { oauthRequired: true, serverId: "srv_asana" },
          }),
        ),
      ),
    );

    const card = await within(conversation()).findByRole("region", {
      name: "Sign in to asana",
    });
    // Not today's layer over the chat: the conversation is still all there.
    expect(
      screen.queryByRole("heading", { name: "Authorization Required" }),
    ).not.toBeInTheDocument();
    expect(within(conversation()).getByText("Plan a trip")).toBeInTheDocument();

    await userEvent.click(
      within(card).getByRole("button", { name: "Connect" }),
    );
    expect(mockInitiateOAuth).toHaveBeenCalledOnce();
    // It couldn't start here, so the card says so and offers it again.
    expect(
      await within(conversation()).findByText(
        "Authorization could not be started. Try again.",
      ),
    ).toBeInTheDocument();
    await userEvent.click(
      within(conversation()).getByRole("button", { name: "Not now" }),
    );
    expect(
      within(conversation()).queryByRole("region", {
        name: "Sign in to asana",
      }),
    ).not.toBeInTheDocument();
  });

  describe("the switch", () => {
    it("keeps today's chat in the frame when it is off", async () => {
      flags.clientPage = false;
      consentAlreadyGiven();
      writeStudy();
      renderPage();

      expect(
        await screen.findByTestId("scenario-chat-tab"),
      ).toBeInTheDocument();
      expect(screen.getByRole("main")).toBeInTheDocument();
      expect(clientPage()).toBeNull();
      expect(chat.options).toBeUndefined();
    });

    it("keeps today's page without the frame, and keeps no answer for it", async () => {
      flags.studyFrame = false;
      consentAlreadyGiven();
      writeStudy();
      renderPage();

      expect(
        await screen.findByTestId("scenario-chat-tab"),
      ).toBeInTheDocument();
      expect(screen.queryByRole("main")).not.toBeInTheDocument();
      expect(clientPage()).toBeNull();
      expect(
        sessionStorage.getItem(
          studyFlagStorageKey("client-page-user-testing", "sbx_page"),
        ),
      ).toBeNull();
    });

    it("stamps the study's turns with the client page only when it is on", async () => {
      consentAlreadyGiven();
      writeStudy();
      const view = renderPage();
      expect(
        await screen.findByRole("region", { name: "Conversation" }),
      ).toBeInTheDocument();
      expect(chat.options?.hostedContext).toMatchObject({
        scenarioId: "sbx_page",
        clientPage: CLIENT_APP_PAGE_STAMP,
      });
      view.unmount();

      // A new study session with the switch off: today's chat, with no stamp.
      sessionStorage.clear();
      flags.clientPage = false;
      chat.options = undefined;
      consentAlreadyGiven();
      writeStudy();
      renderPage();
      expect(
        await screen.findByTestId("scenario-chat-tab"),
      ).toBeInTheDocument();
      expect(chat.options).toBeUndefined();
      const todays = mockPlaygroundChat.mock.lastCall?.[0];
      expect(todays).toMatchObject({ hostedContext: { scenarioId: "sbx_page" } });
      expect(todays).not.toHaveProperty(["hostedContext", "clientPage"]);
    });

    it("is read once per study session: a change or a reload keeps the page", async () => {
      consentAlreadyGiven();
      writeStudy();
      chat.messages = reply;
      const view = renderPage();
      expect(
        await screen.findByText("Lisbon is sunny this weekend."),
      ).toBeInTheDocument();

      flags.clientPage = false;
      view.rerender(inApp(<ScenarioChatPage />));
      expect(clientPage()).not.toBeNull();

      view.unmount();
      renderPage();
      expect(
        await screen.findByText("Lisbon is sunny this weekend."),
      ).toBeInTheDocument();
      expect(clientPage()).not.toBeNull();
      expect(mockPlaygroundChat).not.toHaveBeenCalled();
    });
  });
});
