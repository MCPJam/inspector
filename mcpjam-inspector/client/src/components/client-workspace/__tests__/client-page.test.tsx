import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import {
  act,
  fireEvent,
  render as renderBare,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";
import { createFakeClientSession } from "@/shared/client-session/fake";
import type { SessionView, SignInCard } from "@/shared/client-session/types";
import {
  PLAYGROUND_TOOL_NAMES,
  PRODUCT_CHROME_NAMES,
} from "@/shared/playground-tool-names";
import {
  ClientPage,
  ClientPageParts,
  ClientPageProvider,
} from "../client-page";
import { NO_CLIENT_PAGE_SERVICES } from "../client-page-services";

const CATALOG: NonNullable<SessionView["apps"]["entries"]> = {
  servers: [
    {
      serverId: "parts",
      name: "Parts",
      entries: [
        { kind: "global", toolName: "library", title: "Parts library" },
        { kind: "thread", toolName: "details", title: "Part details" },
      ],
    },
  ],
};
const OPEN = [
  { id: "call-1", serverId: "parts", title: "Parts library", active: false },
  { id: "call-2", serverId: "parts", title: "Part details", active: true },
];
const PLUGINS_ON = { available: true } as const;
const SIGN_IN_CARD: SignInCard = {
  serverName: "Parts",
  serverOrigin: "https://parts.example.com",
  toolName: "list_orders",
  signal: {
    source: "tool_result_meta",
    facets: {
      challengeHeader: "bearer",
      hasResourceMetadata: false,
      hasScope: false,
      hasErrorParams: true,
    },
  },
  explanation:
    "This host tells the user to sign in, but does not retry the call.",
  expiresAt: Date.now() + 60 * 60_000,
};
const SIGN_IN = {
  kind: "sign-in",
  serverId: "parts",
  ownerId: "parts",
  requestId: "call-3",
  card: SIGN_IN_CARD,
} as const;

// Every surface provides the preferences store around its page, as the run page does.
const render = (ui: ReactNode) =>
  renderBare(
    <PreferencesStoreProvider themeMode="light" themePreset="default">
      {ui}
    </PreferencesStoreProvider>,
  );

function makePage(view: Partial<SessionView> = {}) {
  const fake = createFakeClientSession();
  const base = fake.session.view();
  fake.update({
    messages: [
      {
        id: "m1",
        role: "user",
        parts: [{ type: "text", text: "Find me a part" }],
      },
      {
        id: "m2",
        role: "assistant",
        parts: [{ type: "text", text: "Here is the library." }],
      },
    ],
    apps: { entries: CATALOG, open: OPEN },
    capabilities: {
      ...base.capabilities,
      plugins: PLUGINS_ON,
      apps: PLUGINS_ON,
    },
    ...view,
  });
  const dispatch = vi.spyOn(fake.session, "dispatch");
  const renderApp = vi.fn((app: SessionView["apps"]["open"][number]) => (
    <p>{`${app.title} body`}</p>
  ));
  render(
    <ClientPage
      session={fake.session}
      services={{ ...NO_CLIENT_PAGE_SERVICES, renderApp }}
    />,
  );
  return { fake, dispatch, renderApp };
}

describe("ClientPage", () => {
  it("draws the conversation, the Apps sidebar and the side panel from the session", () => {
    const { renderApp } = makePage();
    const conversation = screen.getByRole("region", { name: "Conversation" });
    expect(
      within(conversation).getByText("Find me a part"),
    ).toBeInTheDocument();
    expect(
      within(conversation).getByText("Here is the library."),
    ).toBeInTheDocument();
    expect(
      within(
        screen.getByRole("complementary", { name: "App sidebar" }),
      ).getByText("Parts library"),
    ).toBeInTheDocument();
    const panel = screen.getByRole("tablist", { name: "Side panel" });
    expect(
      within(panel)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Parts library", "Part details"]);
    expect(
      within(panel).getByRole("tab", { name: "Part details" }),
    ).toHaveAttribute("aria-selected", "true");
    // Each open App is drawn by the surface; only the active one shows.
    expect(renderApp.mock.calls.map(([app]) => app.id)).toEqual([
      "call-1",
      "call-2",
    ]);
    expect(
      screen.getByText("Parts library body").parentElement,
    ).not.toBeVisible();
    expect(screen.getByText("Part details body")).toBeVisible();
  });

  it("acts only through the session's dispatch", () => {
    const { dispatch } = makePage();
    fireEvent.click(
      within(
        screen.getByRole("complementary", { name: "App sidebar" }),
      ).getByRole("button", { name: /Parts library/ }),
    );
    const panel = screen.getByRole("tablist", { name: "Side panel" });
    fireEvent.click(within(panel).getByRole("tab", { name: "Parts library" }));
    fireEvent.click(
      within(panel).getByRole("button", { name: "Close Part details" }),
    );
    expect(dispatch.mock.calls.map(([intent]) => intent)).toEqual([
      expect.objectContaining({
        kind: "open-app",
        serverId: "parts",
        toolName: "library",
        entrypoint: "global",
        target: { sessionId: "session", selectionId: "selection" },
      }),
      expect.objectContaining({ kind: "select-app", instanceId: "call-1" }),
      expect.objectContaining({ kind: "close-app", instanceId: "call-2" }),
    ]);
  });

  it("draws the decision and the composer inert where the session takes neither", () => {
    const { fake, dispatch } = makePage();
    const unavailable = {
      available: false,
      reason: "Decided elsewhere.",
    } as const;
    act(() =>
      fake.update({
        pending: [
          {
            kind: "approval",
            source: "mcp",
            ownerId: "run",
            requestId: "call-9",
            call: { toolName: "reserve_seat", input: { seat: 12 } },
          },
          {
            kind: "question",
            mode: "form",
            ownerId: "parts",
            requestId: "ask-1",
            form: {
              kind: "request",
              rendezvousId: "ask-1",
              serverId: "parts",
              mode: "form",
              message: "Which seat?",
              requestedSchema: { type: "object", properties: {} },
              expiresAt: Date.now() + 60_000,
            },
          },
        ],
        capabilities: {
          ...fake.session.view().capabilities,
          approvals: unavailable,
          questions: unavailable,
          conversation: unavailable,
        },
      }),
    );
    const approve = screen.getByRole("button", {
      name: "Approve",
      hidden: true,
    });
    expect(approve.closest("[inert]")).not.toBeNull();
    expect(screen.getByText("Which seat?").closest("[inert]")).not.toBeNull();
    expect(
      document.querySelector("[data-client-part='composer']"),
    ).toHaveAttribute("inert");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("decides through the session where it may", () => {
    const { fake, dispatch } = makePage();
    act(() =>
      fake.update({
        pending: [
          {
            kind: "approval",
            source: "mcp",
            ownerId: "run",
            requestId: "call-9",
            call: { toolName: "reserve_seat", input: {} },
          },
        ],
      }),
    );
    const approve = screen.getByRole("button", { name: "Approve" });
    expect(approve.closest("[inert]")).toBeNull();
    fireEvent.click(approve);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "decide",
        approved: true,
        request: { ownerId: "run", requestId: "call-9" },
      }),
    );
  });

  it("draws a server's sign-in as the client's own card, answered through the session where it may", async () => {
    const { fake, dispatch } = makePage();
    act(() =>
      fake.update({
        pending: [SIGN_IN],
        capabilities: {
          ...fake.session.view().capabilities,
          "sign-in": { available: true },
        },
      }),
    );
    const card = screen.getByRole("region", { name: "Sign in to Parts" });
    expect(card).toHaveTextContent(
      "Parts (https://parts.example.com) needs you to sign in to use list_orders.",
    );
    expect(card).toHaveTextContent("After you sign in, run it again.");
    fireEvent.click(within(card).getByRole("button", { name: "Connect" }));
    // The card holds Not now until its Connect settles, as the client's does.
    const notNow = within(card).getByRole("button", { name: "Not now" });
    await waitFor(() => expect(notNow).toBeEnabled());
    fireEvent.click(notNow);
    const request = { ownerId: "parts", requestId: "call-3" };
    expect(dispatch.mock.calls.map(([intent]) => intent)).toEqual([
      expect.objectContaining({ kind: "sign-in", action: "open", request }),
      expect.objectContaining({ kind: "sign-in", action: "dismiss", request }),
    ]);
  });

  it("draws a sign-in and a task's input inert by their own groups", () => {
    const { fake } = makePage();
    const unavailable = {
      available: false,
      reason: "Decided elsewhere.",
    } as const;
    act(() =>
      fake.update({
        pending: [
          SIGN_IN,
          {
            kind: "question",
            mode: "task-input",
            ownerId: "parts",
            requestId: "task-ask",
            form: {
              kind: "request",
              rendezvousId: "task-ask",
              serverId: "parts",
              mode: "form",
              message: "Which city?",
              requestedSchema: { type: "object", properties: {} },
              expiresAt: Date.now() + 60_000,
            },
          },
        ],
        capabilities: {
          ...fake.session.view().capabilities,
          // Questions alone don't make a task's input answerable here.
          questions: { available: true },
          tasks: unavailable,
          "sign-in": unavailable,
        },
      }),
    );
    expect(
      screen
        .getByRole("region", { name: "Sign in to Parts", hidden: true })
        .closest("[inert]"),
    ).not.toBeNull();
    expect(screen.getByText("Which city?").closest("[inert]")).not.toBeNull();
  });

  it("shows the session's notices beside the conversation", () => {
    const { fake } = makePage();
    act(() =>
      fake.update({
        notices: [
          { id: "sign-in:parts", message: "This server asked you to sign in." },
        ],
      }),
    );
    const notices = document.querySelector<HTMLElement>(
      "[data-client-part='notices']",
    );
    expect(within(notices!).getByRole("status")).toHaveTextContent(
      "This server asked you to sign in.",
    );
  });

  it("shows none of the Playground's tools or MCPJam's own chrome", () => {
    makePage();
    for (const { role, name } of [
      ...Object.values(PLAYGROUND_TOOL_NAMES).flat(),
      ...PRODUCT_CHROME_NAMES,
    ]) {
      const found = role
        ? screen.queryAllByRole(role, { name, hidden: true })
        : screen.queryAllByText(name);
      expect(found, `${role ?? "text"} ${String(name)}`).toEqual([]);
    }
  });

  it("offers each App's quick action and settings, and dispatches them", async () => {
    const { dispatch } = makePage({
      apps: {
        entries: {
          servers: [
            {
              ...CATALOG.servers[0]!,
              settings: {},
              entries: [
                ...CATALOG.servers[0]!.entries,
                {
                  kind: "quick-action",
                  toolName: "library",
                  title: "New part",
                },
              ],
            },
          ],
        },
        open: [],
      },
    });
    const sidebar = screen.getByRole("complementary", { name: "App sidebar" });
    fireEvent.click(within(sidebar).getByRole("button", { name: "New part" }));
    fireEvent.pointerDown(
      within(sidebar).getByRole("button", { name: "Parts library options" }),
      { button: 0, ctrlKey: false, pointerType: "mouse" },
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Settings" }));
    expect(dispatch.mock.calls.map(([intent]) => intent)).toEqual([
      expect.objectContaining({
        kind: "quick-action",
        serverId: "parts",
        toolName: "library",
      }),
      expect.objectContaining({ kind: "settings", serverId: "parts" }),
    ]);
  });

  it("draws a server's open settings in the side panel and saves them through the session", async () => {
    const document = {
      schema: {
        type: "object",
        properties: { sound: { type: "boolean", title: "Sound" } },
      },
      values: { sound: true },
    };
    const { dispatch } = makePage({
      apps: {
        entries: {
          servers: [{ ...CATALOG.servers[0]!, settings: { document } }],
        },
        open: [
          OPEN[0]!,
          {
            id: "settings:parts",
            serverId: "parts",
            title: "Parts settings",
            active: true,
            kind: "settings",
          },
        ],
      },
    });
    const settings = screen.getByRole("region", { name: "Parts settings" });
    expect(
      within(screen.getByRole("tablist", { name: "Side panel" })).getByRole(
        "tab",
        { name: "Parts settings" },
      ),
    ).toHaveAttribute("aria-selected", "true");
    fireEvent.click(within(settings).getByRole("switch"));
    fireEvent.click(
      within(settings).getByRole("button", { name: "Save settings" }),
    );
    await waitFor(() =>
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "settings",
          serverId: "parts",
          set: { sound: false },
        }),
      ),
    );
  });

  it("opens a plugin link in a reply in the App whose tool it names", () => {
    const { dispatch } = makePage({
      messages: [
        {
          id: "m1",
          role: "assistant",
          parts: [
            {
              type: "text",
              text: "[Open the library](chatgpt://plugins/server-parts/app/library)",
            },
          ],
        },
      ],
      apps: { entries: { ...CATALOG, deepLinks: "chatgpt" }, open: [] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Open the library" }));
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "open-app",
        serverId: "parts",
        toolName: "library",
        entrypoint: "global",
      }),
    );
  });

  it("draws a server's sign-in as the client's card, answered through the session", () => {
    const { fake, dispatch } = makePage();
    const request = { ownerId: "parts", requestId: "parts#1" };
    act(() =>
      fake.update({
        pending: [
          { kind: "sign-in", ...request, serverId: "parts", serverName: "Parts" },
        ],
        capabilities: {
          ...fake.session.view().capabilities,
          "sign-in": { available: true },
        },
      }),
    );
    const card = screen.getByRole("region", { name: "Sign in to Parts" });
    expect(card).toHaveTextContent("Parts needs you to sign in.");
    fireEvent.click(within(card).getByRole("button", { name: "Connect" }));
    expect(dispatch).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "sign-in", request, action: "open" }),
    );
    // The conversation stays: the card sits in it, not over it.
    expect(
      within(screen.getByRole("region", { name: "Conversation" })).getByText(
        "Here is the library.",
      ),
    ).toBeInTheDocument();
  });

  it("tells the person why a reply failed", () => {
    const { fake } = makePage();
    act(() =>
      fake.update({
        notices: [{ id: "reply-failed", message: "Couldn't get a reply." }],
      }),
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Couldn't get a reply.",
    );
  });

  it("keeps a message the session didn't take in the composer", async () => {
    const { dispatch } = makePage();
    dispatch.mockResolvedValue({ ok: false, reason: "refused" });
    const composer = screen.getByPlaceholderText("Message…");
    fireEvent.change(composer, { target: { value: "Find a bolt" } });
    await act(async () => {
      fireEvent.submit(composer.closest("form")!);
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "send", text: "Find a bolt" }),
    );
    expect(composer).toHaveValue("Find a bolt");
  });

  it("draws a live chat's tool approval in its card and decides it through the session", () => {
    const fake = createFakeClientSession();
    fake.update({
      messages: [
        {
          id: "m1",
          role: "assistant",
          parts: [
            {
              type: "tool-reserve_seat",
              toolCallId: "call-9",
              input: { seat: 12 },
              state: "approval-requested",
              approval: { id: "approval-9" },
            },
          ],
        },
      ],
      pending: [
        {
          kind: "approval",
          source: "mcp",
          ownerId: "call-9",
          requestId: "approval-9",
        },
      ],
    });
    const dispatch = vi.spyOn(fake.session, "dispatch");
    render(
      <ClientPage
        session={fake.session}
        services={{
          ...NO_CLIENT_PAGE_SERVICES,
          useLiveChat: () => ({
            toolsMetadata: {},
            toolServerMap: {},
            updateModelContext: vi.fn(),
            optionalServers: {
              servers: [{ serverId: "maps", serverName: "Maps", useOAuth: true }],
              add: vi.fn(),
            },
          }),
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "decide",
        approved: true,
        request: { ownerId: "call-9", requestId: "approval-9" },
      }),
    );
    // The study's optional servers stay addable from the composer.
    expect(
      screen.getByRole("button", { name: "Add optional server" }),
    ).toBeInTheDocument();
  });

  it("gives a shell the same parts to lay out itself", () => {
    const fake = createFakeClientSession();
    fake.update({
      apps: { entries: CATALOG, open: [] },
      capabilities: {
        ...fake.session.view().capabilities,
        plugins: PLUGINS_ON,
      },
    });
    render(
      <ClientPageProvider
        session={fake.session}
        services={NO_CLIENT_PAGE_SERVICES}
      >
        <ClientPageParts.AppsSidebar />
        <ClientPageParts.SidePanel />
      </ClientPageProvider>,
    );
    expect(screen.getByRole("region", { name: "Apps" })).toBeInTheDocument();
    expect(
      screen.getByRole("tablist", { name: "Side panel" }),
    ).toBeInTheDocument();
    // Outside its provider a part refuses to render.
    expect(() => render(<ClientPageParts.Conversation />)).toThrow(
      "This part of the page couldn't load.",
    );
  });
});
