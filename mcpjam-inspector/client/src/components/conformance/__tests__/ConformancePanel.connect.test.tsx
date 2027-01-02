import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  mockRunProtocol,
  createProtocolResult,
  setupSuccessfulRunMocks,
  clickRow,
  continueSetup,
  runToCompletion,
  SERVER_FIELD,
  serverRow,
  suiteHeader,
  isCollapsed,
  createHttpServer,
  resetPanelTest,
} from "./conformance-panel-harness";
import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "@/lib/toast";
import { ConformanceTab } from "../ConformanceTab";
import { useConformanceRunRequest } from "../conformance-run-request";
import {
  ConformanceServerPicker,
  ProtocolVersionSelect,
  RUN_LABEL,
} from "../ConformancePageChrome";
import { SUITE_COPY } from "../conformance-ui";

beforeEach(resetPanelTest);

describe("ConformanceTab", () => {
  // The page writes the active tab to `?view=`; start each test without it.
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("offers only Run before the first run", () => {
    const server = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
      />,
    );
    // One Run in the header and one under the prompt, and nothing else: the
    // server and protocol pickers join once a run has started.
    expect(screen.getAllByRole("button", { name: RUN_LABEL })).toHaveLength(2);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("shows the run header once a run has started", async () => {
    setupSuccessfulRunMocks();
    const server = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
        history={<p>History table</p>}
      />,
    );
    await runToCompletion();

    // Back and the server's name, then Run again and when it ran; no
    // Overview/History tabs and no pickers in the run's header.
    expect(screen.getByTestId("conformance-run-back")).toHaveTextContent(
      "Conformance",
    );
    expect(screen.getByRole("heading", { name: "alpha" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Overview" })).toBeNull();
    expect(screen.queryByRole("button", { name: "History" })).toBeNull();
    expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled();
    expect(screen.getByText(/ · UI$/)).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    // No save target, so no Settings.
    expect(
      screen.queryByRole("button", { name: "Settings" }),
    ).not.toBeInTheDocument();
  });

  it("connects the page's server when step 1 opens, and waits for it", async () => {
    setupSuccessfulRunMocks();
    const disconnected = createHttpServer({
      name: "alpha",
      connectionStatus: "disconnected",
    });
    const onConnectServer = vi.fn(async () => "ready" as const);
    const { rerender } = render(
      <ConformanceTab
        server={disconnected}
        servers={[disconnected]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );

    // No Connect to click: it starts connecting in the background.
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await waitFor(() =>
      expect(onConnectServer).toHaveBeenCalledWith("alpha", { signIn: false }),
    );
    expect(onConnectServer).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(mockRunProtocol).not.toHaveBeenCalled();

    // The connect lands: the page re-renders with the connected server.
    const connected = createHttpServer({ name: "alpha" });
    rerender(
      <ConformanceTab
        server={connected}
        servers={[connected]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );
    await continueSetup();
    fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
  });

  it("connects a server as soon as it is picked in step 1", async () => {
    const user = userEvent.setup();
    const alpha = createHttpServer({ name: "alpha" });
    const beta = createHttpServer({
      name: "beta",
      connectionStatus: "disconnected",
    });
    const onConnectServer = vi.fn(async () => "ready" as const);
    const error = vi.spyOn(toast, "error");
    const loading = vi.spyOn(toast, "loading");
    const success = vi.spyOn(toast, "success");
    const { rerender } = render(
      <ConformanceTab
        server={alpha}
        servers={[alpha, beta]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );

    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    // alpha is connected already: nothing to do on open.
    expect(onConnectServer).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: SERVER_FIELD }));
    await user.click(serverRow("beta"));
    expect(onConnectServer).toHaveBeenCalledWith("beta", { signIn: false });
    // One toast says it is connecting, then settles into the result.
    expect(loading).toHaveBeenCalledWith("Connecting beta...");
    // Not while beta is still loading into the session.
    expect(success).not.toHaveBeenCalled();
    const connectedBeta = createHttpServer({ name: "beta" });
    rerender(
      <ConformanceTab
        server={alpha}
        servers={[alpha, connectedBeta]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );
    await waitFor(() =>
      expect(success).toHaveBeenCalledWith("beta connected", {
        id: loading.mock.results[0]!.value,
      }),
    );
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
    loading.mockRestore();
    success.mockRestore();
  });

  it("lists the project's servers not loaded yet, and connects one from step 1", async () => {
    const user = userEvent.setup();
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const onConnectServer = vi.fn(async () => "ready" as const);
    const props = {
      onSelectServer: vi.fn(),
      onConnectServer,
      projectServerNames: ["alpha", "notion"],
    };
    const { rerender } = render(
      <ConformanceTab server={alpha} servers={[alpha]} {...props} />,
    );

    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await user.click(screen.getByRole("button", { name: SERVER_FIELD }));
    // Listed as not connected; picking it connects it.
    await user.click(serverRow("notion"));
    expect(onConnectServer).toHaveBeenCalledWith("notion", { signIn: false });
    expect(screen.getByRole("button", { name: SERVER_FIELD })).toHaveTextContent(
      "notion",
    );
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();

    // Connected: the session loads it, and the steps go on.
    const notion = createHttpServer({ name: "notion" });
    rerender(
      <ConformanceTab server={alpha} servers={[alpha, notion]} {...props} />,
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
  });

  it("lets History start a run with no server picked, as the header does", async () => {
    // History's empty states read the page's run request; without a picked
    // server the page must still provide it, or they lose their Run.
    function HistoryRun() {
      const request = useConformanceRunRequest();
      return request ? (
        <button type="button" onClick={request.run}>
          History run
        </button>
      ) : null;
    }
    const alpha = createHttpServer({ name: "alpha" });
    window.history.replaceState(null, "", "/conformance?view=history");
    render(
      <ConformanceTab
        server={null}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        history={<HistoryRun />}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "History run" }));

    // The same setup steps the header's Run opens.
    expect(
      await screen.findByRole("button", { name: "Continue" }),
    ).toBeInTheDocument();
    window.history.replaceState(null, "", "/");
  });

  it("connects the page's server when it arrives after step 1 opened", async () => {
    const onConnectServer = vi.fn(async () => "ready" as const);
    const props = { onSelectServer: vi.fn(), onConnectServer };
    // The server list is still loading when Run opens the steps.
    const { rerender } = render(
      <ConformanceTab server={null} servers={[]} {...props} />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    expect(onConnectServer).not.toHaveBeenCalled();

    const alpha = createHttpServer({
      name: "alpha",
      connectionStatus: "disconnected",
    });
    rerender(<ConformanceTab server={alpha} servers={[alpha]} {...props} />);
    await waitFor(() =>
      expect(onConnectServer).toHaveBeenCalledWith("alpha", { signIn: false }),
    );
    expect(onConnectServer).toHaveBeenCalledTimes(1);
  });

  it("reads no failure for a server named like an object built-in", async () => {
    // `in` would find the inherited `constructor` and loop on clearing it.
    const server = createHttpServer({ name: "constructor" });
    render(
      <ConformanceTab
        server={server}
        serverTimeouts={{}}
        servers={[server]}
        onSelectServer={vi.fn()}
        onConnectServer={vi.fn(async () => "ready" as const)}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);

    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      screen.getByRole("heading", { name: "Set what you'd like to test" }),
    ).toBeInTheDocument();
  });

  it("keeps each server's connect failure when they settle out of order", async () => {
    const user = userEvent.setup();
    const alpha = createHttpServer({ name: "alpha" });
    const beta = createHttpServer({
      name: "beta",
      connectionStatus: "disconnected",
    });
    const gamma = createHttpServer({
      name: "gamma",
      connectionStatus: "disconnected",
    });
    const settle: Record<string, (outcome: "failed") => void> = {};
    const onConnectServer = vi.fn(
      (name: string) =>
        new Promise<"failed">((resolve) => (settle[name] = resolve)),
    );
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha, beta, gamma]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);

    // beta, then gamma: gamma's connect fails first, beta's after it.
    await user.click(screen.getByRole("button", { name: SERVER_FIELD }));
    await user.click(serverRow("beta"));
    await user.click(screen.getByRole("button", { name: SERVER_FIELD }));
    await user.click(serverRow("gamma"));
    await act(async () => settle.gamma!("failed"));
    await act(async () => settle.beta!("failed"));

    // gamma is the one picked, and its failure is still the one shown.
    expect(await screen.findByRole("alert")).toHaveTextContent(
      `Couldn't connect to "gamma"`,
    );
  });

  it("connects a server that dropped before Run again, then runs", async () => {
    setupSuccessfulRunMocks();
    const connected = createHttpServer({ name: "alpha" });
    const onConnectServer = vi.fn(async () => "ready" as const);
    const { rerender } = render(
      <ConformanceTab
        server={connected}
        servers={[connected]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );
    await runToCompletion();
    mockRunProtocol.mockClear();

    // Dropped after the first run: Run again connects it before running.
    const dropped = { ...connected, connectionStatus: "disconnected" as const };
    rerender(
      <ConformanceTab
        server={dropped}
        servers={[dropped]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    await waitFor(() =>
      expect(onConnectServer).toHaveBeenCalledWith("alpha", { signIn: false }),
    );
    expect(mockRunProtocol).not.toHaveBeenCalled();

    rerender(
      <ConformanceTab
        server={connected}
        servers={[connected]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
  });

  it("names the server and offers Retry or Edit when the connect fails", async () => {
    const server = createHttpServer({
      name: "alpha",
      connectionStatus: "failed",
      lastError: "connect ECONNREFUSED 127.0.0.1:3000",
    });
    const onConnectServer = vi.fn(async () => "failed" as const);
    const onEditServer = vi.fn();
    const error = vi.spyOn(toast, "error");
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
        onEditServer={onEditServer}
      />,
    );

    // Opening step 1 connects the page's server in the background.
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(`Couldn't connect to "alpha"`);
    expect(alert).toHaveTextContent("connect ECONNREFUSED 127.0.0.1:3000");
    expect(error).toHaveBeenCalledWith(
      "Couldn't connect to alpha. Retry below, or edit its connection.",
      expect.objectContaining({ id: expect.anything() }),
    );
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();

    fireEvent.click(
      within(alert).getByRole("button", { name: "Edit connection" }),
    );
    expect(onEditServer).toHaveBeenCalledWith("alpha");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(onConnectServer).toHaveBeenCalledTimes(2));
    expect(onConnectServer).toHaveBeenLastCalledWith("alpha", {
      signIn: false,
    });
  });

  it("clears the connect alert once the server connects some other way", async () => {
    const server = createHttpServer({
      name: "alpha",
      connectionStatus: "failed",
    });
    const props = {
      onSelectServer: vi.fn(),
      onConnectServer: vi.fn(async () => "failed" as const),
      onEditServer: vi.fn(),
    };
    const { rerender } = render(
      <ConformanceTab server={server} servers={[server]} {...props} />,
    );

    // Opening step 1 connects the page's server in the background.
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    // Fixed from Edit connection, which reconnects without the picker.
    const connected = { ...server, connectionStatus: "connected" as const };
    rerender(
      <ConformanceTab server={connected} servers={[connected]} {...props} />,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());

    // A later drop is a new state, not the old failure coming back.
    const dropped = { ...server, connectionStatus: "disconnected" as const };
    rerender(
      <ConformanceTab server={dropped} servers={[dropped]} {...props} />,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("asks to sign in again when the connect needs reauthorization", async () => {
    const server = createHttpServer({
      name: "alpha",
      connectionStatus: "disconnected",
    });
    const onConnectServer = vi.fn(async () => "reauth" as const);
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );

    // Opening step 1 connects the page's server in the background.
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("It needs you to sign in again.");

    // Retrying would hit the same missing sign-in, so the button opens it.
    expect(
      within(alert).queryByRole("button", { name: "Retry" }),
    ).not.toBeInTheDocument();
    fireEvent.click(within(alert).getByRole("button", { name: "Sign in" }));
    await waitFor(() =>
      expect(onConnectServer).toHaveBeenLastCalledWith("alpha", {
        signIn: true,
      }),
    );
  });

  it("keeps Run enabled with no servers, and the setup says to add one", () => {
    render(
      <ConformanceTab server={null} servers={[]} onSelectServer={vi.fn()} />,
    );

    // Run in the header and under the prompt, both enabled.
    const runButtons = screen.getAllByRole("button", { name: RUN_LABEL });
    expect(runButtons).toHaveLength(2);
    for (const button of runButtons) expect(button).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "Add server" }),
    ).not.toBeInTheDocument();

    fireEvent.click(runButtons[0]);
    expect(
      screen.getByText("Add a server to run conformance checks."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  });

  it("lists servers with their status, and no Connect", async () => {
    const user = userEvent.setup();
    const alpha = createHttpServer({
      name: "alpha",
      connectionStatus: "disconnected",
    });
    const beta = createHttpServer({ name: "beta" });
    const onSelect = vi.fn();
    render(
      <ConformanceServerPicker
        servers={[alpha, beta]}
        selectedName="alpha"
        onSelect={onSelect}
      />,
    );

    const trigger = screen.getByRole("button", { name: "Server" });
    expect(trigger).toHaveTextContent("alpha");
    await user.click(trigger);

    // Servers only: no groups tab, and Add server stays under the list.
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add server" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Disconnected" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Connected" })).toBeInTheDocument();
    // Picking a server connects it, so no row offers Connect.
    expect(screen.queryByRole("button", { name: /^Connect / })).toBeNull();

    await user.click(serverRow("beta"));
    expect(onSelect).toHaveBeenCalledWith("beta");
  });

  it("lists protocol versions newest first, after Auto", async () => {
    const user = userEvent.setup();
    render(<ProtocolVersionSelect value="auto" onChange={vi.fn()} />);
    await user.click(
      screen.getByRole("combobox", { name: "Protocol version" }),
    );
    const versions = screen
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(versions[0]).toBe("Auto (negotiated)");
    const dated = versions.slice(1);
    expect(dated).toEqual([...dated].sort().reverse());
    expect(dated[0]).toBe("2026-07-28");
  });

  it("shows a not-applicable reason only when its row is open, in neutral", async () => {
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        checks: [
          {
            id: "modern-server-discover",
            category: "protocol",
            title: "Modern Server Discovery",
            description: "server/discover returns the supported protocol versions, capabilities, and server identity.",
            status: "skipped",
            skipReason: "not-applicable",
            durationMs: 0,
            error: {
              message:
                "Not applicable to the legacy era (run pinned to 2025-11-25)",
            },
          },
        ],
      }),
    });
    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();
    fireEvent.click(suiteHeader("protocol"));

    // Shut, an era skip stays in the inert content without a row preview.
    const reason = screen.getByText(/Not applicable to the legacy era/);
    expect(isCollapsed(reason)).toBe(true);

    clickRow("Modern Server Discovery");
    expect(isCollapsed(reason)).toBe(false);
    expect(reason).toHaveClass("text-muted-foreground");
    expect(reason).not.toHaveClass("text-red-600");
  });

  it("shows every suite once a run starts", async () => {
    setupSuccessfulRunMocks();
    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    for (const suite of ["protocol", "apps", "tasks", "oauth"] as const) {
      expect(
        within(suiteHeader(suite)).getByText(SUITE_COPY[suite].title),
      ).toBeInTheDocument();
    }
  });
});
