import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScenarioChatPage } from "../ScenarioChatPage";
import { scenarioIntroDismissedStorageKey } from "../useScenarioHostIntroGate";
import { studyFlagStorageKey } from "../study-frame-page";
import {
  clearScenarioSession,
  readScenarioSession,
  writeScenarioSession,
  type ScenarioSession,
} from "@/lib/scenario-session";
import { clearHostedOAuthResumeMarker } from "@/lib/hosted-oauth-resume";

// The same doubles as ScenarioChatPage.test.tsx, with the `study-frame` flag
// under the test's control.
const {
  flags,
  mockConvexAuthState,
  mockWorkOsAuthState,
  mockGetAccessToken,
  mockGetStoredTokens,
  mockValidateHostedServer,
  mockCheckHostedServerOAuthRequirement,
  mockChatTabV2,
  mockAuthFetch,
} = vi.hoisted(() => ({
  flags: { studyFrame: true as boolean | undefined },
  mockConvexAuthState: { isAuthenticated: true, isLoading: false },
  mockWorkOsAuthState: {
    user: { id: "user_123" } as { id: string } | null,
    isLoading: false,
  },
  mockGetAccessToken: vi.fn(),
  mockGetStoredTokens: vi.fn(),
  mockValidateHostedServer: vi.fn(),
  mockCheckHostedServerOAuthRequirement: vi.fn(),
  mockChatTabV2: vi.fn(),
  mockAuthFetch: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({ mutation: vi.fn().mockResolvedValue({ ok: true }) }),
  useConvexAuth: () => mockConvexAuthState,
  useMutation: () => vi.fn().mockResolvedValue({ status: "ok" }),
  useQuery: () => undefined,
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

vi.mock("@/lib/session-token", () => ({ authFetch: mockAuthFetch }));

vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({ capture: vi.fn() }),
  useFeatureFlagEnabled: (key: string) =>
    key === "study-frame" ? flags.studyFrame : undefined,
}));

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

vi.mock("@/lib/apis/web/servers-api", () => ({
  validateHostedServer: mockValidateHostedServer,
  checkHostedServerOAuthRequirement: mockCheckHostedServerOAuthRequirement,
}));

vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (selector: (state: { themeMode: "light" }) => unknown) =>
    selector({ themeMode: "light" }),
}));

vi.mock("@/components/hosted/ScenarioPlaygroundChat", () => ({
  ScenarioPlaygroundChat: (props: { onOAuthRequired?: () => void }) => {
    mockChatTabV2(props);
    return (
      <div data-testid="scenario-chat-tab">
        <button type="button" onClick={() => props.onOAuthRequired?.()}>
          Trigger OAuth
        </button>
      </div>
    );
  },
}));

vi.mock("@/lib/oauth/mcp-oauth", () => ({
  getStoredTokens: mockGetStoredTokens,
  initiateOAuth: vi.fn(async () => ({ success: false })),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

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
  scenarioId = "sbx_frame",
  servers = [toolServer],
  surface,
  payload,
}: {
  scenarioId?: string;
  servers?: Server[];
  surface?: "preview" | "share_link";
  payload?: Partial<ScenarioSession["payload"]>;
} = {}) {
  writeScenarioSession({
    scenarioId,
    accessVersion: 1,
    ...(surface ? { surface } : {}),
    payload: {
      projectId: "ws_1",
      scenarioId,
      name: "Frame Scenario",
      description: "",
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

function consentAlreadyGiven(scenarioId = "sbx_frame") {
  sessionStorage.setItem(scenarioIntroDismissedStorageKey(scenarioId), "1");
}

const stage = () => screen.getByRole("main");

/** Every prop set the chat was ever mounted with. */
const chatMounts = () =>
  mockChatTabV2.mock.calls.map(
    ([props]) =>
      props as {
        scenarioComposerBlocked?: boolean;
        scenarioComposerBlockedReason?: string;
      },
  );

describe("ScenarioChatPage with the study frame", () => {
  beforeEach(() => {
    flags.studyFrame = true;
    clearScenarioSession();
    clearHostedOAuthResumeMarker();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState({}, "", "/");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = { id: "user_123" };
    mockGetAccessToken.mockReset().mockResolvedValue("workos-token");
    mockGetStoredTokens.mockReset().mockReturnValue(null);
    mockValidateHostedServer
      .mockReset()
      .mockResolvedValue({ success: true, status: "connected", initInfo: null });
    mockCheckHostedServerOAuthRequirement.mockReset().mockResolvedValue({
      useOAuth: true,
      requiresAuthorization: true,
      effectiveAuthMethod: "oauth",
      serverUrl: null,
    });
    mockChatTabV2.mockReset();
    mockAuthFetch.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("the recording notice", () => {
    it("takes the stage, with the chat not mounted behind it", async () => {
      writeStudy({
        payload: { chatUi: { surfaces: { tasks: { items: [{ id: "t", title: "Try it" }] } } } },
      });

      render(<ScenarioChatPage />);

      const notice = await within(stage()).findByRole("heading", {
        name: "This session will be recorded",
      });
      expect(notice).toBeInTheDocument();
      expect(
        screen.getByText(/What to try is in the top right\./),
      ).toBeInTheDocument();
      // A step in the chat's place, not a dialog over it.
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(screen.queryByTestId("scenario-chat-tab")).not.toBeInTheDocument();
      expect(mockChatTabV2).not.toHaveBeenCalled();
    });

    it("mounts the chat on Continue, with nothing blocking its composer", async () => {
      writeStudy();

      render(<ScenarioChatPage />);
      await userEvent.click(
        await screen.findByRole("button", { name: "Continue" }),
      );

      expect(await screen.findByTestId("scenario-chat-tab")).toBeInTheDocument();
      expect(
        screen.queryByText("This session will be recorded"),
      ).not.toBeInTheDocument();
      await waitFor(() =>
        expect(mockChatTabV2).toHaveBeenLastCalledWith(
          expect.objectContaining({ scenarioComposerBlocked: false }),
        ),
      );
      // Consent and authorization never reach the composer as a block.
      for (const props of chatMounts()) {
        expect(props.scenarioComposerBlockedReason).not.toBe(
          "Get started or authorize to send messages…",
        );
      }
    });

    it("leaves on Leave, and Rejoin asks again", async () => {
      writeStudy();

      render(<ScenarioChatPage />);
      await userEvent.click(await screen.findByRole("button", { name: "Leave" }));

      expect(
        within(stage()).getByRole("heading", { name: "You left this session" }),
      ).toBeInTheDocument();
      expect(mockChatTabV2).not.toHaveBeenCalled();

      await userEvent.click(
        screen.getByRole("button", { name: "Rejoin this session" }),
      );
      expect(
        within(stage()).getByRole("heading", {
          name: "This session will be recorded",
        }),
      ).toBeInTheDocument();
    });

    it("sends the study preview's Leave back to the study", async () => {
      writeStudy({ surface: "preview" });
      const onExit = vi.fn();

      render(<ScenarioChatPage onExitScenarioChat={onExit} />);
      await userEvent.click(await screen.findByRole("button", { name: "Leave" }));

      expect(onExit).toHaveBeenCalledTimes(1);
      expect(readScenarioSession()).toBeNull();
      expect(window.location.pathname).toBe("/user-testing/sbx_frame");
    });
  });

  describe("server sign-in", () => {
    beforeEach(() => {
      // A guest, so nothing is stored to verify: the server needs Authorize.
      mockConvexAuthState.isAuthenticated = false;
      mockWorkOsAuthState.user = null;
      consentAlreadyGiven();
    });

    it("takes the stage with today's Authorize and the reworded row", async () => {
      writeStudy({ servers: [oauthServer] });

      render(<ScenarioChatPage />);

      expect(
        await within(stage()).findByRole("heading", {
          name: "Authorization required",
        }),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Authorize" })).toBeInTheDocument();
      expect(
        screen.getByText("You'll return here after you authorize."),
      ).toBeInTheDocument();
      expect(mockChatTabV2).not.toHaveBeenCalled();
    });

    it("holds the stage while the authorization probe is unanswered", async () => {
      let answer: (value: unknown) => void = () => {};
      mockCheckHostedServerOAuthRequirement.mockImplementation(
        () => new Promise((resolve) => (answer = resolve)),
      );
      writeStudy({ servers: [oauthServer] });

      render(<ScenarioChatPage />);

      expect(
        await within(stage()).findByRole("status"),
      ).toHaveTextContent("Connecting to this session's tools…");
      expect(mockChatTabV2).not.toHaveBeenCalled();

      await act(async () =>
        answer({
          useOAuth: true,
          requiresAuthorization: true,
          effectiveAuthMethod: "oauth",
          serverUrl: null,
        }),
      );
      expect(
        await screen.findByRole("heading", { name: "Authorization required" }),
      ).toBeInTheDocument();
      expect(mockChatTabV2).not.toHaveBeenCalled();
    });
  });

  it("keeps today's skip once an authorization fails", async () => {
    consentAlreadyGiven();
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockValidateHostedServer.mockRejectedValue(
      new Error('Authentication failed for MCP server "asana": invalid_token (401)'),
    );
    writeStudy({ servers: [oauthServer] });

    render(<ScenarioChatPage />);

    await waitFor(
      () =>
        expect(
          screen.getByRole("button", { name: "Authorize again" }),
        ).toBeInTheDocument(),
      { timeout: 3_000 },
    );
    expect(
      screen.getByText(
        "Tools from servers you don't authorize won't work in this session.",
      ),
    ).toBeInTheDocument();
    expect(mockChatTabV2).not.toHaveBeenCalled();

    await userEvent.click(
      screen.getByRole("button", { name: "Continue without authorizing" }),
    );

    expect(await screen.findByTestId("scenario-chat-tab")).toBeInTheDocument();
    expect(mockChatTabV2).toHaveBeenLastCalledWith(
      expect.objectContaining({ scenarioComposerBlocked: false }),
    );
  });

  it("shows connecting until the session's tools answer, then the chat", async () => {
    consentAlreadyGiven();
    let answer: (value: unknown) => void = () => {};
    mockValidateHostedServer.mockImplementation(
      () => new Promise((resolve) => (answer = resolve)),
    );
    writeStudy();

    render(<ScenarioChatPage />);

    expect(await within(stage()).findByRole("status")).toHaveTextContent(
      "Connecting to this session's tools…",
    );
    expect(mockChatTabV2).not.toHaveBeenCalled();

    await act(async () => answer({ success: true, status: "connected" }));

    expect(await screen.findByTestId("scenario-chat-tab")).toBeInTheDocument();
    // It mounts ready: no frame of it ever waited on the study.
    for (const props of chatMounts()) {
      expect(props.scenarioComposerBlocked).toBe(false);
    }
  });

  it("shows a model that needs repair as a step, and never mounts the chat", async () => {
    consentAlreadyGiven();
    writeStudy({
      payload: { modelReadiness: { ready: false, code: "org_keys_required" } },
    });

    render(<ScenarioChatPage />);

    expect(
      await within(stage()).findByRole("heading", {
        name: "This study's model cannot run with its current connection",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Ask the study owner or an editor to choose/),
    ).toBeInTheDocument();
    expect(mockChatTabV2).not.toHaveBeenCalled();
  });

  it("keeps today's authorization layer over the chat for a 401 after the session starts", async () => {
    consentAlreadyGiven();
    mockCheckHostedServerOAuthRequirement.mockResolvedValue({
      useOAuth: true,
      requiresAuthorization: false,
      effectiveAuthMethod: "discover",
      serverUrl: null,
    });
    writeStudy({ servers: [oauthServer] });

    render(<ScenarioChatPage />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Trigger OAuth" }),
    );

    expect(
      await screen.findByRole("heading", { name: "Authorization Required" }),
    ).toBeInTheDocument();
    // The conversation stays: the layer is over the chat, not in its place.
    expect(screen.getByTestId("scenario-chat-tab")).toBeInTheDocument();
  });

  it("puts an unreachable server on the notices line, dismissibly", async () => {
    consentAlreadyGiven();
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockValidateHostedServer.mockRejectedValue(new Error("Bad Gateway"));
    writeStudy();

    render(<ScenarioChatPage />);

    const notice = await screen.findByText(/tool couldn't be reached\./, undefined, {
      timeout: 5_000,
    });
    expect(notice.closest("[data-slot='app-banner']")).toHaveTextContent(
      "tool couldn't be reached. Anything that needs this server won't work in this session. You can still chat. Let whoever shared this link know.",
    );
    expect(screen.getByTestId("scenario-chat-tab")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/couldn't be reached/)).not.toBeInTheDocument();
  });

  describe("the study bar", () => {
    it("names the client and shows a wordmark that is not a link", async () => {
      consentAlreadyGiven();
      writeStudy();

      render(<ScenarioChatPage />);

      expect(
        await screen.findByRole("heading", { level: 1, name: "ChatGPT" }),
      ).toBeInTheDocument();
      const wordmark = screen.getByAltText("MCPJam");
      expect(wordmark.closest("button, a")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "MCPJam" }),
      ).not.toBeInTheDocument();
    });

    it("keeps Copy link in one menu for phones", async () => {
      consentAlreadyGiven();
      const user = userEvent.setup();
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(window.navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });
      writeStudy();
      const study = { ...readScenarioSession()!, shareToken: "tok_frame" };
      writeScenarioSession(study);
      // A stored share token is redeemed again on load.
      mockAuthFetch.mockResolvedValue(
        new Response(
          JSON.stringify({
            scenarioId: study.scenarioId,
            accessVersion: 1,
            bootstrap: study.payload,
          }),
        ),
      );

      render(<ScenarioChatPage />);
      await user.click(await screen.findByRole("button", { name: "More options" }));
      await user.click(await screen.findByRole("menuitem", { name: "Copy link" }));

      expect(writeText).toHaveBeenCalledWith(
        expect.stringContaining("tok_frame"),
      );
    });
  });

  describe("the flag", () => {
    it("is read once per study session and kept for the rest of it", async () => {
      consentAlreadyGiven();
      writeStudy();

      const view = render(<ScenarioChatPage />);
      expect(await screen.findByTestId("scenario-chat-tab")).toBeInTheDocument();
      expect(sessionStorage.getItem(studyFlagStorageKey("study-frame", "sbx_frame"))).toBe("1");

      // Switched off mid-session: this session keeps its frame...
      flags.studyFrame = false;
      view.rerender(<ScenarioChatPage />);
      expect(screen.getByRole("main")).toBeInTheDocument();

      // ...and a reload keeps it too.
      view.unmount();
      render(<ScenarioChatPage />);
      expect(await screen.findByTestId("scenario-chat-tab")).toBeInTheDocument();
      expect(screen.getByRole("main")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "MCPJam" })).toBeNull();
    });

    it("keeps today's page, overlays and all, when it is off or absent", async () => {
      flags.studyFrame = undefined;
      writeStudy();

      render(<ScenarioChatPage />);

      // Today's recording notice is a dialog over the mounted chat.
      expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
      expect(screen.getByTestId("scenario-chat-tab")).toBeInTheDocument();
      expect(mockChatTabV2).toHaveBeenLastCalledWith(
        expect.objectContaining({
          scenarioComposerBlocked: true,
          scenarioComposerBlockedReason:
            "Get started or authorize to send messages…",
        }),
      );
      // Under the dialog, so hidden from the accessibility tree for now.
      expect(
        screen.getByRole("button", { name: "MCPJam", hidden: true }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("main")).not.toBeInTheDocument();
      // Unknown is not an answer: nothing is kept before the session starts.
      expect(sessionStorage.getItem(studyFlagStorageKey("study-frame", "sbx_frame"))).toBeNull();
    });

    it("shows the frame once a late flag answers on, before the session starts", async () => {
      flags.studyFrame = undefined;
      writeStudy();

      const view = render(<ScenarioChatPage />);
      expect(await screen.findByRole("alertdialog")).toBeInTheDocument();

      flags.studyFrame = true;
      view.rerender(<ScenarioChatPage />);

      expect(
        within(stage()).getByRole("heading", {
          name: "This session will be recorded",
        }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(sessionStorage.getItem(studyFlagStorageKey("study-frame", "sbx_frame"))).toBe("1");

      // A reload keeps it, whatever the flag says by then.
      flags.studyFrame = undefined;
      view.unmount();
      render(<ScenarioChatPage />);
      expect(
        await within(stage()).findByRole("heading", {
          name: "This session will be recorded",
        }),
      ).toBeInTheDocument();
    });

    it("keeps today's page once a session starts before the flag answers", async () => {
      flags.studyFrame = undefined;
      consentAlreadyGiven();
      writeStudy();

      const view = render(<ScenarioChatPage />);
      expect(await screen.findByTestId("scenario-chat-tab")).toBeInTheDocument();
      await waitFor(() =>
        expect(mockChatTabV2).toHaveBeenLastCalledWith(
          expect.objectContaining({ scenarioComposerBlocked: false }),
        ),
      );
      expect(sessionStorage.getItem(studyFlagStorageKey("study-frame", "sbx_frame"))).toBe("0");

      // A late "on" doesn't swap the page under the tester...
      flags.studyFrame = true;
      view.rerender(<ScenarioChatPage />);
      expect(screen.queryByRole("main")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "MCPJam" })).toBeInTheDocument();

      // ...and neither does a reload.
      view.unmount();
      render(<ScenarioChatPage />);
      expect(await screen.findByTestId("scenario-chat-tab")).toBeInTheDocument();
      expect(screen.queryByRole("main")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "MCPJam" })).toBeInTheDocument();
    });

    it("keeps its answer for the page when storage refuses it", async () => {
      flags.studyFrame = undefined;
      consentAlreadyGiven();
      writeStudy();
      const getItem = Storage.prototype.getItem;
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key: string) {
        if (key === studyFlagStorageKey("study-frame", "sbx_frame")) throw new Error("Storage refused");
        return getItem.call(this, key);
      });
      const setItem = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === studyFlagStorageKey("study-frame", "sbx_frame")) throw new Error("Storage refused");
        setItem.call(this, key, value);
      });

      const view = render(<ScenarioChatPage />);
      expect(await screen.findByTestId("scenario-chat-tab")).toBeInTheDocument();

      // A late "on" still doesn't swap the page under the tester.
      flags.studyFrame = true;
      view.rerender(<ScenarioChatPage />);
      expect(screen.queryByRole("main")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "MCPJam" })).toBeInTheDocument();
    });
  });
});
