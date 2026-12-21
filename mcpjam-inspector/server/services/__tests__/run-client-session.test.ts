import { describe, expect, it, vi } from "vitest";
import { AUTH_CHALLENGE_DISMISSED_MESSAGE } from "../../../shared/auth-challenge";
import { clientSessionContractSuite } from "../../../shared/client-session/contract-suite";
import type {
  ClientIntent,
  ClientIntentInput,
  SessionView,
  SignInCard,
} from "../../../shared/client-session/types";
import type { HarnessPresentation } from "../../../shared/unattended-workspace";
import {
  createRunClientSession,
  modelPageView,
  runMessages,
  type RunWorkspaceActions,
} from "../run-client-session";

clientSessionContractSuite("run client session", (now) => {
  let workspaceId = "run";
  const executions: ClientIntent[] = [];
  const adapter = createRunClientSession({
    sessionId: "run",
    surface: "swarms",
    now,
    presentation: () => ({ sharedWorkspace: { id: workspaceId } }),
    perform: vi.fn(),
    ended: () => false,
  });
  let clear = () => {};
  return {
    session: adapter.session,
    executions,
    update(state) {
      // The run's page showing another workspace is a new selection.
      if (state.selectionId) workspaceId = state.selectionId;
      if (!state.pending) return;
      clear();
      const [item] = state.pending;
      clear = item
        ? adapter.present(item, async (decision) => {
            executions.push(decision);
          })
        : () => {};
    },
  };
});

// A client with plugin extensions on, as one whose run shows a catalog has.
const HOST = { mcpProfile: { apps: { pluginExtensions: { enabled: true } } } };
const CATALOG = {
  servers: [
    {
      serverId: "parts",
      name: "Parts",
      entries: [
        {
          kind: "global" as const,
          toolName: "library",
          title: "Parts library",
        },
      ],
    },
  ],
};

function makeRun(
  options: {
    workspace?: RunWorkspaceActions;
    presentation?: HarnessPresentation;
    open?: SessionView["apps"]["open"];
  } = {},
) {
  const presentation = options.presentation ?? {
    sharedWorkspace: { id: "run" },
    appCatalog: CATALOG,
  };
  const perform = vi.fn(async () => {});
  const run = createRunClientSession({
    sessionId: "run",
    host: HOST,
    surface: "swarms",
    presentation: () => presentation,
    openApps: () => options.open ?? [],
    workspace: options.workspace,
    perform,
    ended: () => false,
  });
  const dispatch = (input: ClientIntentInput) =>
    run.session.dispatch({
      ...input,
      target: { sessionId: "run", selectionId: "run" },
      id: crypto.randomUUID(),
    });
  return { run, perform, dispatch };
}

describe("the run page's view", () => {
  it("shows the transcript's text as messages, bounded as the text projection was", () => {
    const messages = runMessages({
      messages: [
        ...Array.from({ length: 120 }, (_, index) => ({
          role: "user" as const,
          text: `turn ${index}`,
        })),
        { role: "app" },
        { role: "assistant", text: "   " },
        { role: "assistant", text: "x".repeat(9000) },
      ],
    });
    expect(messages).toHaveLength(98);
    expect(messages[0]).toMatchObject({
      role: "user",
      parts: [{ type: "text", text: "turn 23" }],
    });
    expect(messages.at(-1)).toMatchObject({
      role: "assistant",
      parts: [{ type: "text", text: "x".repeat(8192) }],
    });
    expect(new Set(messages.map(({ id }) => id)).size).toBe(messages.length);
  });

  it("lists the open Apps and the catalog, and offers them only with a workspace to act", () => {
    const open = [
      { id: "call-1", serverId: "parts", title: "Parts library", active: true },
    ];
    const withWorkspace = makeRun({
      open,
      workspace: { open: vi.fn(), select: vi.fn(), close: vi.fn() },
    }).run.session.view();
    expect(withWorkspace.apps).toEqual({ entries: CATALOG, open });
    expect(withWorkspace.capabilities.apps).toEqual({ available: true });
    expect(
      makeRun({ open }).run.session.view().capabilities.apps.available,
    ).toBe(false);
  });

  it("draws every decision inert on the model's page and keeps the rest", () => {
    const view = makeRun({
      workspace: { open: vi.fn(), select: vi.fn(), close: vi.fn() },
    }).run.session.view();
    const page = modelPageView(view);
    for (const group of [
      "approvals",
      "questions",
      "consents",
      "sign-in",
      "tasks",
    ] as const) {
      expect(page.capabilities[group]).toMatchObject({ available: false });
    }
    expect(page.capabilities.apps).toEqual(view.capabilities.apps);
    expect(page.capabilities.conversation).toEqual(
      view.capabilities.conversation,
    );
    expect({ ...page, capabilities: view.capabilities }).toEqual(view);
  });

  it("shows the call a pending approval waits on while the decision page makes it", async () => {
    const { run, perform } = makeRun();
    let shown: SessionView | undefined;
    perform.mockImplementation(async () => {
      shown = run.session.view();
    });
    await run.drive({
      control: {
        kind: "approval",
        requestId: "call-9",
        toolName: "reserve",
        input: { seat: 12 },
      },
      expected: true,
    });
    expect(perform).toHaveBeenCalledOnce();
    expect(shown?.pending).toEqual([
      {
        kind: "approval",
        source: "mcp",
        requestId: "call-9",
        ownerId: "run",
        call: { toolName: "reserve", input: { seat: 12 } },
      },
    ]);
    expect(run.session.view().pending).toEqual([]);
  });
});

describe("the run page's intents", () => {
  it("opens an entry and retries discovery through the workspace", async () => {
    const workspace = {
      open: vi.fn(async () => {}),
      select: vi.fn(),
      close: vi.fn(),
    };
    const { dispatch } = makeRun({ workspace });
    await expect(
      dispatch({
        kind: "open-app",
        serverId: "parts",
        toolName: "library",
        entrypoint: "global",
      }),
    ).resolves.toEqual({ ok: true, outcome: "executed" });
    await expect(
      dispatch({ kind: "retry-discovery", serverId: "parts" }),
    ).resolves.toMatchObject({ ok: true });
    expect(workspace.open.mock.calls).toEqual([
      [
        {
          kind: "open-app",
          serverId: "parts",
          toolName: "library",
          entrypoint: "global",
        },
      ],
      [{ kind: "retry-discovery", serverId: "parts" }],
    ]);
  });

  it("selects and closes only an open App", async () => {
    const workspace = {
      open: vi.fn(),
      select: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    const { dispatch } = makeRun({
      workspace,
      open: [
        {
          id: "call-1",
          serverId: "parts",
          title: "Parts library",
          active: false,
        },
      ],
    });
    await expect(
      dispatch({ kind: "select-app", instanceId: "call-1" }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      dispatch({ kind: "close-app", instanceId: "call-1" }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      dispatch({ kind: "close-app", instanceId: "gone" }),
    ).resolves.toEqual({ ok: false, reason: "stale" });
    expect(workspace.select).toHaveBeenCalledWith("call-1");
    expect(workspace.close).toHaveBeenCalledOnce();
  });

  it("carries out an App's quick action, settings and mention search through the workspace, where its catalog offers them", async () => {
    const workspace = {
      open: vi.fn(async () => {}),
      select: vi.fn(),
      close: vi.fn(),
    };
    const parts = {
      ...CATALOG.servers[0]!,
      entries: [
        ...CATALOG.servers[0]!.entries,
        { kind: "quick-action" as const, toolName: "library", title: "New part" },
      ],
      settings: {},
      mentions: { toolName: "search_parts" },
    };
    const { dispatch } = makeRun({
      workspace,
      presentation: { sharedWorkspace: { id: "run" }, appCatalog: { servers: [parts] } },
    });
    const offered = [
      { kind: "quick-action", serverId: "parts", toolName: "library" },
      { kind: "settings", serverId: "parts" },
      { kind: "settings", serverId: "parts", set: { density: "compact" } },
      { kind: "mention", serverId: "parts", query: "bolt" },
    ] as const;
    for (const intent of offered) {
      await expect(dispatch(intent)).resolves.toEqual({ ok: true, outcome: "executed" });
    }
    expect(workspace.open.mock.calls).toEqual(offered.map((intent) => [intent]));
    for (const intent of [
      { kind: "quick-action", serverId: "parts", toolName: "details" },
      { kind: "settings", serverId: "orders" },
      { kind: "mention", serverId: "orders", query: "" },
    ] as const) {
      await expect(dispatch(intent)).resolves.toEqual({ ok: false, reason: "unsupported" });
    }
    // A part that failed may have reached the server, so its outcome is lost.
    workspace.open.mockRejectedValueOnce(new Error("The server couldn't save the settings."));
    await expect(dispatch({ kind: "settings", serverId: "parts", set: { density: "cozy" } }))
      .resolves.toEqual({ ok: false, reason: "lost" });
  });

  it("refuses the page's intents without a workspace and every message, which no run takes", async () => {
    const { dispatch } = makeRun();
    await expect(
      dispatch({
        kind: "open-app",
        serverId: "parts",
        toolName: "library",
        entrypoint: "global",
      }),
    ).resolves.toEqual({ ok: false, reason: "unsupported" });
    await expect(dispatch({ kind: "send", text: "hi" })).resolves.toEqual({
      ok: false,
      reason: "unsupported",
    });
  });
});

const CARD: SignInCard = {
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
  expiresAt: 0,
};
const signIn = (serverId: string, requestId = `${serverId}-call`) => ({
  serverId,
  requestId,
  card: CARD,
});
const answer = (
  serverId: string,
  action: "open" | "dismiss",
  requestId = `${serverId}-call`,
) =>
  ({
    kind: "sign-in",
    request: { ownerId: serverId, requestId },
    action,
  }) as const;
const workspace = () => ({ open: vi.fn(), select: vi.fn(), close: vi.fn() });

describe("a server's sign-in on the run page", () => {
  it("waits as the client's card until Not now answers it, since a run can't start the sign-in", async () => {
    const { run, dispatch } = makeRun({ workspace: workspace() });
    run.askSignIn(signIn("parts"));
    const view = run.session.view();
    expect(view.pending).toEqual([
      {
        kind: "sign-in",
        serverId: "parts",
        ownerId: "parts",
        requestId: "parts-call",
        card: CARD,
      },
    ]);
    expect(view.status).toBe("waiting");
    expect(view.capabilities["sign-in"]).toEqual({ available: true });
    // Nothing was sent, so Connect leaves the card for Not now to answer.
    await expect(dispatch(answer("parts", "open"))).resolves.toEqual({
      ok: false,
      reason: "refused",
    });
    expect(run.session.view().pending).toHaveLength(1);
    await expect(dispatch(answer("parts", "dismiss"))).resolves.toEqual({
      ok: true,
      outcome: "executed",
    });
    expect(run.session.view()).toMatchObject({
      pending: [],
      status: "idle",
      notices: [],
    });
  });

  it("tells the person once, rather than asking again, when a server they put off asks again", async () => {
    const { run, dispatch } = makeRun({ workspace: workspace() });
    run.askSignIn(signIn("parts"));
    await dispatch(answer("parts", "dismiss"));
    run.askSignIn(signIn("parts", "second-call"));
    run.askSignIn(signIn("parts", "third-call"));
    expect(run.session.view()).toMatchObject({
      pending: [],
      notices: [
        { id: "sign-in:parts", message: AUTH_CHALLENGE_DISMISSED_MESSAGE },
      ],
    });
  });

  it("keeps one card a server, at most four cards and at most three notices", async () => {
    const { run, dispatch } = makeRun({ workspace: workspace() });
    for (const server of ["a", "b", "c", "d", "e"])
      run.askSignIn(signIn(server));
    run.askSignIn(signIn("e", "newer"));
    expect(
      run.session.view().pending.map(({ requestId }) => requestId),
    ).toEqual(["b-call", "c-call", "d-call", "newer"]);
    await dispatch(answer("e", "dismiss", "newer"));
    for (const server of ["b", "c", "d"])
      await dispatch(answer(server, "dismiss"));
    for (const server of ["b", "c", "d", "e"])
      run.askSignIn(signIn(server, "again"));
    expect(run.session.view().notices.map(({ id }) => id)).toEqual([
      "sign-in:c",
      "sign-in:d",
      "sign-in:e",
    ]);
  });

  it("takes no sign-in where the run shows no client page", async () => {
    const { run, dispatch } = makeRun();
    run.askSignIn(signIn("parts"));
    expect(run.session.view().capabilities["sign-in"]).toMatchObject({
      available: false,
    });
    await expect(dispatch(answer("parts", "dismiss"))).resolves.toEqual({
      ok: false,
      reason: "unsupported",
    });
  });
});

describe("a task's input on the run page", () => {
  it("waits as the task's own while the decision page answers it", async () => {
    const { run, perform } = makeRun();
    let shown: SessionView | undefined;
    perform.mockImplementation(async () => {
      shown = run.session.view();
    });
    await run.drive({
      control: {
        kind: "question",
        task: true,
        request: {
          kind: "request",
          rendezvousId: "task-ask",
          serverId: "parts",
          mode: "form",
          message: "Which city?",
          requestedSchema: {
            type: "object",
            properties: { city: { type: "string" } },
          },
          expiresAt: Date.now() + 30_000,
        },
      },
      expected: { action: "accept", content: { city: "Lima" } },
    });
    expect(perform).toHaveBeenCalledOnce();
    expect(shown?.pending).toEqual([
      expect.objectContaining({
        kind: "question",
        mode: "task-input",
        requestId: "task-ask",
      }),
    ]);
    expect(shown?.capabilities.tasks).toEqual({ available: true });
    expect(modelPageView(shown!).capabilities.tasks).toMatchObject({
      available: false,
    });
  });
});
