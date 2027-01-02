import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  enabledFlags,
  mockRunProtocol,
  mockRunTasks,
  mockStartOAuth,
  mockSubmitCode,
  mockCompleteOAuth,
  createProtocolResult,
  createOAuthResult,
  setupSuccessfulRunMocks,
  clickRun,
  continueSetup,
  runToCompletion,
  suiteHeader,
  isCollapsed,
  createHttpServer,
  createStdioServer,
  resetPanelTest,
} from "./conformance-panel-harness";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { MCPConformanceResult } from "@mcpjam/sdk";
import { MCP_TASKS_CHECK_IDS } from "@mcpjam/sdk/browser";
import { ConformanceTab } from "../ConformanceTab";
import { RUN_LABEL } from "../ConformancePageChrome";
import { deferred } from "@mcpjam/testing/unit";

beforeEach(resetPanelTest);

describe("ConformanceTab", () => {
  // The page writes the active tab to `?view=`; start each test without it.
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("falls back to Overview when ?view=history has no History tab", () => {
    window.history.replaceState(null, "", "/?view=history");
    try {
      render(<ConformanceTab server={createHttpServer()} />);

      // No history was passed, so there is no tab to return from.
      expect(screen.queryByRole("tab", { name: "History" })).toBeNull();
      expect(
        screen.getByText("Run your first conformance check"),
      ).toBeInTheDocument();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("runs the tasks suite and badges its verdict", async () => {
    setupSuccessfulRunMocks();
    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    // The whole suite, and no tool, since none was set.
    expect(mockRunTasks).toHaveBeenCalledWith("http-server", {
        runTimeoutSeconds: 300,
        remainingRunTimeoutMs: expect.any(Number),
        signal: expect.any(AbortSignal),
      protocolVersion: "2025-11-25",
    });
    expect(within(suiteHeader("tasks")).getByText("PASSED")).toBeDefined();
  });

  it("leaves the flagged update check out of a whole-suite Tasks run", async () => {
    enabledFlags.delete("conformance-tasks-update-check");
    setupSuccessfulRunMocks();
    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    expect(mockRunTasks).toHaveBeenCalledWith(
      "http-server",
      expect.objectContaining({
        checkIds: MCP_TASKS_CHECK_IDS.filter(
          (id) => id !== "tasks-update-ack-shape",
        ),
      }),
    );
  });

  it("marks Protocol and OAuth as not applicable for stdio servers", async () => {
    setupSuccessfulRunMocks();
    render(<ConformanceTab server={createStdioServer()} />);
    await runToCompletion();

    // Both suites share the same reason from the SDK's canRunConformance.
    expect(
      screen.getAllByText(/requires an HTTP transport/i).length,
    ).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("NOT APPLICABLE").length).toBeGreaterThanOrEqual(
      2,
    );
    expect(mockRunProtocol).not.toHaveBeenCalled();
  });

  it("resolves Auto once and forwards that version to Protocol and OAuth", async () => {
    setupSuccessfulRunMocks();
    render(<ConformanceTab server={createHttpServer()} />);

    await clickRun();

    await waitFor(() => {
      expect(mockRunProtocol).toHaveBeenCalledWith("http-server", {
        runTimeoutSeconds: 300,
        remainingRunTimeoutMs: expect.any(Number),
        signal: expect.any(AbortSignal),
        protocolVersion: "2025-11-25",
      });
    });
    await waitFor(() => {
      expect(mockStartOAuth).toHaveBeenCalledWith(
        expect.objectContaining({
          oauthProfile: expect.objectContaining({
            protocolVersion: "2025-11-25",
          }),
        }),
      );
    });
  });

  it("threads a pinned protocol version into the protocol and OAuth runs", async () => {
    const user = userEvent.setup();
    setupSuccessfulRunMocks();
    const server = createHttpServer();
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
      />,
    );

    // The version is picked in the setup steps.
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await user.click(
      screen.getByRole("combobox", { name: "Select protocol version" }),
    );
    await user.click(screen.getByRole("option", { name: "2026-07-28" }));
    await continueSetup();
    fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));

    await waitFor(() => {
      expect(mockRunProtocol).toHaveBeenLastCalledWith("http-server", {
        runTimeoutSeconds: 300,
        remainingRunTimeoutMs: expect.any(Number),
        signal: expect.any(AbortSignal),
        protocolVersion: "2026-07-28",
      });
    });
    await waitFor(() => {
      expect(mockStartOAuth).toHaveBeenLastCalledWith(
        expect.objectContaining({
          oauthProfile: expect.objectContaining({
            protocolVersion: "2026-07-28",
          }),
        }),
      );
    });
  });

  it("opens an errored suite on its error and what it would have run", async () => {
    setupSuccessfulRunMocks();
    mockRunProtocol.mockRejectedValue(new Error("protocol endpoint down"));
    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    expect(within(suiteHeader("protocol")).getByText("ERROR")).toBeDefined();
    expect(screen.getByText("protocol endpoint down")).toBeInTheDocument();
    expect(
      screen.getByText(/checks in this suite\. Not run yet/),
    ).toBeInTheDocument();

    // The row shows the canonical title; the explanation stays shut until
    // the row itself is opened.
    const explanation = screen.getByText("Server responds to ping requests.");
    expect(isCollapsed(explanation)).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /^Ping/ }));

    expect(isCollapsed(explanation)).toBe(false);
  });

  it("narrows the protocol catalog to the pinned version's era", async () => {
    const user = userEvent.setup();
    const server = createHttpServer();
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();

    // Auto resolves before step 2, so only its negotiated era is listed.
    expect(screen.getByText("Ping")).toBeDefined();
    expect(screen.queryByText("Modern Client Handshake")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await user.click(
      screen.getByRole("combobox", { name: "Select protocol version" }),
    );
    await user.click(screen.getByRole("option", { name: "2025-06-18" }));
    await continueSetup();

    // A legacy pin drops the modern-only checks entirely.
    expect(screen.queryByText("Modern Client Handshake")).toBeNull();
    expect(screen.getByText("Ping")).toBeDefined();
  });

  it("replaces the catalog with real results once a suite runs", async () => {
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        checks: [
          {
            id: "ping",
            category: "core",
            title: "Ping",
            description: "Round trip",
            status: "passed",
            durationMs: 1,
          },
        ],
      }),
    });
    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    expect(screen.getByText("Round trip")).toBeInTheDocument();
    expect(screen.queryByText(/checks in this suite\. Not run yet/)).toBeNull();
  });

  it("shows a running suite as running, not as the not-yet-run catalog", async () => {
    const pending = deferred<{
      success: true;
      result: MCPConformanceResult;
    }>();
    setupSuccessfulRunMocks();
    mockRunProtocol.mockReturnValue(pending.promise);

    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();

    // The catalog line would read "not run yet", which is exactly wrong
    // while the run is live.
    await screen.findByText(/Running \d+ checks/);
    expect(within(suiteHeader("protocol")).getByText("RUNNING")).toBeDefined();
    expect(screen.queryByText(/checks in this suite\. Not run yet/)).toBeNull();

    pending.resolve({ success: true, result: createProtocolResult() });
    await waitFor(() => {
      expect(within(suiteHeader("protocol")).getByText("PASSED")).toBeDefined();
    });
  });

  it("stays in the run for OAuth between the callback and the result", async () => {
    // A popup that opened: this test is about the callback, not a blocker.
    const openSpy = vi
      .spyOn(window, "open")
      .mockReturnValue({} as unknown as Window);
    const poll = deferred<{ phase: string; result?: unknown }>();
    setupSuccessfulRunMocks();
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "session-1",
      authorizationUrl: "https://auth.example.com/authorize?state=st-1",
    });
    mockSubmitCode.mockResolvedValue({ success: true });
    mockCompleteOAuth.mockReturnValue(poll.promise);

    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();

    await screen.findByText("Waiting for browser authorization...");
    expect(suiteHeader("oauth").getAttribute("aria-expanded")).toBe("true");

    // The callback lands and the run moves from "waiting" to polling. The
    // suite must still read as a live run, never as the pre-run catalog.
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        data: { type: "OAUTH_CALLBACK", code: "auth-code", state: "st-1" },
      }),
    );

    await waitFor(() => {
      expect(mockCompleteOAuth).toHaveBeenCalledWith("session-1", { signal: expect.any(AbortSignal) });
    });
    expect(within(suiteHeader("oauth")).getByText("RUNNING")).toBeDefined();
    expect(screen.queryByText(/checks in this suite\. Not run yet/)).toBeNull();

    poll.resolve({ phase: "complete", result: createOAuthResult() });
    await waitFor(() => {
      expect(within(suiteHeader("oauth")).getByText("PASSED")).toBeDefined();
    });
    openSpy.mockRestore();
  });

  it("asks for sign-in at the top of the run, not in the OAuth suite at its end", async () => {
    const openSpy = vi
      .spyOn(window, "open")
      .mockReturnValue({} as unknown as Window);
    // Held back, so the run is on screen before sign-in is needed.
    const oauthStart = deferred<{
      phase: "authorization_needed";
      sessionId: string;
      authorizationUrl: string;
    }>();
    setupSuccessfulRunMocks();
    mockStartOAuth.mockReturnValue(oauthStart.promise);

    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();
    // The live region is there, empty, before sign-in is needed, so filling it
    // is announced; inserted with its text, it may not be.
    const announcement = await screen.findByTestId(
      "conformance-oauth-announcement",
    );
    expect(announcement.getAttribute("role")).toBe("status");
    expect(announcement.textContent).toBe("");
    oauthStart.resolve({
      phase: "authorization_needed",
      sessionId: "session-1",
      authorizationUrl: "https://auth.example.com/authorize",
    });

    // Below the fold, a run waiting on sign-in looked like one that never
    // stops loading (CQT-97).
    await screen.findByText("Waiting for browser authorization...");
    const prompt = screen.getByTestId("conformance-oauth-prompt");
    expect(screen.getByTestId("conformance-oauth-announcement")).toBe(
      announcement,
    );
    expect(announcement.textContent).toBe(
      "This run is waiting for you to sign in.",
    );
    expect(
      prompt.compareDocumentPosition(suiteHeader("protocol")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      within(prompt).getByRole("button", { name: "Open sign-in page" }),
    ).toBeDefined();
    expect(
      within(prompt).getByRole("button", { name: "Skip OAuth" }),
    ).toBeDefined();
    // One prompt: the OAuth suite points at it rather than repeating it.
    expect(
      screen.getAllByRole("button", { name: "Skip OAuth" }),
    ).toHaveLength(1);
    expect(
      screen.getByText(
        "Waiting for sign-in. Use the prompt at the top of the run.",
      ),
    ).toBeDefined();
    openSpy.mockRestore();
  });

  it("offers the authorization page and a skip when the browser blocks the popup", async () => {
    const openSpy = vi
      .spyOn(window, "open")
      .mockReturnValue(null as unknown as Window);
    setupSuccessfulRunMocks();
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "session-1",
      authorizationUrl: "https://auth.example.com/authorize",
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();

    // The blocked-window dialog asks; the note at the top of the run would
    // repeat the same message and buttons, so it waits until the window opens.
    await screen.findByRole("alertdialog");
    expect(screen.queryByTestId("conformance-oauth-prompt")).toBeNull();
    expect(
      screen.queryByText("Waiting for browser authorization..."),
    ).toBeNull();
    // The OAuth suite warns too: a spinner there reads as a run that never
    // finishes (CQT-97).
    expect(
      screen.getByTestId("conformance-oauth-suite-blocked"),
    ).toBeDefined();

    // Opening it again from a click is what a popup blocker lets through. The
    // blocked-window dialog sits over the page, so its button is the one in
    // reach.
    openSpy.mockReturnValue({} as unknown as Window);
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Open sign-in page",
      }),
    );
    expect(openSpy).toHaveBeenLastCalledWith(
      "https://auth.example.com/authorize",
      expect.stringMatching(/^oauth_authorization_/),
      expect.any(String),
    );
    await screen.findByText("Waiting for browser authorization...");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    openSpy.mockRestore();
  });

  it("skips OAuth while it waits, leaving it not scored rather than failed", async () => {
    const openSpy = vi
      .spyOn(window, "open")
      .mockReturnValue({} as unknown as Window);
    setupSuccessfulRunMocks();
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "session-1",
      authorizationUrl: "https://auth.example.com/authorize",
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();
    await screen.findByText("Waiting for browser authorization...");

    fireEvent.click(screen.getByRole("button", { name: "Skip OAuth" }));

    const header = await waitFor(() =>
      screen
        .getByText("OAuth was skipped, so it is not scored for this run.")
        .closest("button"),
    );
    expect(within(header!).getByText("NOT APPLICABLE")).toBeDefined();
    expect(within(header!).queryByText("FAILED")).toBeNull();

    // The checks were skipped, not ruled out, so the list says so.
    fireEvent.click(header!);
    expect(screen.getByText(/checks in this suite\. Not run\./)).toBeDefined();
    expect(screen.queryByText(/None apply to this server/)).toBeNull();

    // A consent that completes late cannot bring the suite back.
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        data: { type: "OAUTH_CALLBACK", code: "late-code" },
      }),
    );
    expect(mockSubmitCode).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });

  it("keeps OAuth skipped when a callback already submitting finishes after the skip", async () => {
    const openSpy = vi
      .spyOn(window, "open")
      .mockReturnValue({} as unknown as Window);
    const submit = deferred<{ success: boolean }>();
    setupSuccessfulRunMocks();
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "session-1",
      authorizationUrl: "https://auth.example.com/authorize?state=st-1",
    });
    mockSubmitCode.mockReturnValue(submit.promise);
    mockCompleteOAuth.mockResolvedValue({
      phase: "complete",
      result: createOAuthResult(),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();
    await screen.findByText("Waiting for browser authorization...");

    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        data: { type: "OAUTH_CALLBACK", code: "auth-code", state: "st-1" },
      }),
    );
    await waitFor(() => expect(mockSubmitCode).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "Skip OAuth" }));
    submit.resolve({ success: true });
    await submit.promise;

    const header = await waitFor(() =>
      screen
        .getByText("OAuth was skipped, so it is not scored for this run.")
        .closest("button"),
    );
    expect(within(header!).getByText("NOT APPLICABLE")).toBeDefined();
    expect(mockCompleteOAuth).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });

  it("never opens an authorization URL that is not http or https", async () => {
    const openSpy = vi
      .spyOn(window, "open")
      .mockReturnValue({} as unknown as Window);
    setupSuccessfulRunMocks();
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "session-1",
      authorizationUrl: "javascript:alert(document.domain)",
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();

    await screen.findByText(/authorization URL is not an http or https/);
    expect(openSpy).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "Open sign-in page" }),
    ).toBeNull();
    openSpy.mockRestore();
  });

  it("runs the OAuth suite without a negative-checks opt-in", async () => {
    setupSuccessfulRunMocks();
    render(<ConformanceTab server={createHttpServer()} />);

    // The negative checks are part of the OAuth suite now — no toggle gates
    // them, and the client sends no opt-in flag.
    expect(screen.queryByText("Run negative OAuth checks")).toBeNull();

    await clickRun();

    await waitFor(() => {
      expect(mockStartOAuth).toHaveBeenCalledTimes(1);
    });
    expect(mockStartOAuth.mock.calls[0][0]).not.toHaveProperty(
      "runNegativeChecks",
    );
  });
});
