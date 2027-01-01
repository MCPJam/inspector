import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  enabledFlags,
  mockRunEvents,
  mockRunProtocol,
  mockRunTasks,
  createProtocolResult,
  createAppsResult,
  createTasksResult,
  createOAuthResult,
  setupSuccessfulRunMocks,
  clickRun,
  runToCompletion,
  SERVER_FIELD,
  suiteHeader,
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
import type { MCPConformanceResult } from "@mcpjam/sdk";
import { toast } from "@/lib/toast";
import { ConformanceTab } from "../ConformanceTab";
import { RUN_LABEL } from "../ConformancePageChrome";
import { SUITE_COPY } from "../conformance-ui";
import { deferred } from "@mcpjam/testing/unit";

beforeEach(resetPanelTest);

describe("ConformanceTab", () => {
  // The page writes the active tab to `?view=`; start each test without it.
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it.each([false, true])(
    "lists Events as not selected only when the flag is on (%s)",
    async (enabled) => {
      if (enabled) enabledFlags.add("conformance-events-enabled");
      setupSuccessfulRunMocks();
      render(<ConformanceTab server={createHttpServer()} />);
      await runToCompletion();
      const row = screen.queryByText("Events")?.closest("button");
      if (enabled)
        expect(within(row!).getByText("NOT SELECTED")).toBeInTheDocument();
      else expect(row).toBeUndefined();
      expect(mockRunEvents).not.toHaveBeenCalled();
    },
  );

  it("explains an unsupported version above the live score without changing results", async () => {
    setupSuccessfulRunMocks({ protocol: createProtocolResult({
      passed: false,
      protocolVersion: "2026-07-28",
      checks: [{ id: "completion-complete", category: "protocol", title: "Completion", description: "Completion", status: "failed", durationMs: 1,
        error: { message: 'MCP server "http-server" doesn\'t support MCP protocol version 2026-07-28, which this client is pinned to. It offers 2025-06-18.' } }],
    }) });
    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("http-server doesn’t support 2026-07-28. Checks requiring that version could not run.");
    expect(alert).toHaveTextContent("Server offers: 2025-06-18.");
    expect(screen.getAllByText("Completion").length).toBeGreaterThan(0);
  });

  it("shows a pooled score headline with denominator, and readiness advice worth 0 points", async () => {
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        checks: [
          {
            id: "ping",
            category: "core",
            title: "Ping",
            description: "Ping.",
            status: "passed",
            durationMs: 1,
          },
          {
            id: "tools-list",
            category: "tools",
            title: "Tools List",
            description: "List tools.",
            status: "skipped",
            skipReason: "not-applicable",
            durationMs: 0,
          },
        ],
        protocolVersion: "2025-11-25",
        readiness: [
          {
            id: "readiness-deprecated-feature-use",
            title: "Deprecated Feature Use",
            severity: "warning",
            specStrength: "Deprecation Notice",
            message: "Cacheable results advertise ttlMs: 0",
          },
        ],
      } as Partial<MCPConformanceResult>),
      apps: createAppsResult({
        checks: [
          {
            id: "ui-tool-metadata-valid",
            category: "tools",
            title: "UI Tool Metadata Valid",
            description: "ui",
            status: "passed",
            durationMs: 1,
          },
        ],
      }),
      oauth: createOAuthResult({
        steps: [
          {
            step: "request_without_token",
            title: "Initial MCP Request",
            summary: "first",
            status: "passed",
            durationMs: 1,
            logs: [],
            httpAttempts: [],
          },
        ],
      }),
    });
    mockRunTasks.mockResolvedValue({
      success: true,
      result: createTasksResult({
        checks: [
          {
            id: "tasks-invalid-task-id-rejected",
            category: "lifecycle",
            title: "Invalid Task Id Rejected",
            description: "unknown task id",
            status: "passed",
            durationMs: 1,
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    // Pooled: 4/4 applicable across the suites = 100. The deprecation advisory
    // from protocol readiness is listed but worth 0 points.
    expect(screen.getAllByText("100").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Conformant, with guidance.")).toBeInTheDocument();
    // The denominator travels with the number.
    expect(screen.getByText("4/4")).toBeInTheDocument();

    // The advisory sits in the one container above the
    // suites, closed with a count until opened.
    const advice = screen.getByRole("button", {
      name: /^Additional enhancements/,
    });
    expect(advice).toHaveAttribute("aria-expanded", "false");
    expect(within(advice).getByText("1 suggested")).toBeInTheDocument();
    fireEvent.click(advice);
    const row = screen.getByText("Deprecated Feature Use").closest("li")!;
    expect(row).toHaveTextContent(
      "Suggested (Deprecated) Protocol Deprecated Feature Use",
    );
  });

  it("shows no number when nothing was applicable", async () => {
    const notApplicable = (id: string) => ({
      id,
      category: "tools" as const,
      title: id,
      description: id,
      status: "skipped" as const,
      skipReason: "not-applicable" as const,
      durationMs: 0,
    });
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        checks: [notApplicable("tools-list")],
      }),
      apps: createAppsResult({
        checks: [notApplicable("ui-tool-metadata-valid")],
      }),
      oauth: createOAuthResult({ passed: false, outcome: "not-applicable" }),
    });
    mockRunTasks.mockResolvedValue({
      success: true,
      result: createTasksResult({
        checks: [
          {
            ...notApplicable("tasks-invalid-task-id-rejected"),
            category: "lifecycle",
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    // Every check ran and none applied: a percentage would be noise dressed
    // as a number, so the card says so in words.
    expect(
      screen.getByText("Nothing applicable to score on this server."),
    ).toBeInTheDocument();
    expect(screen.queryByText("%")).toBeNull();
    const protocolHeader = screen.getByText(SUITE_COPY.protocol.title).closest("button")!;
    expect(within(protocolHeader).getByText("NOT APPLICABLE")).toBeInTheDocument();
    const appsHeader = screen.getByText(SUITE_COPY.apps.title).closest("button")!;
    expect(within(appsHeader).getByText("NOT APPLICABLE")).toBeInTheDocument();
    expect(
      within(appsHeader).getByText("Apps doesn't apply to this server."),
    ).toBeInTheDocument();
    expect(appsHeader).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(appsHeader);
    expect(appsHeader).toHaveAttribute("aria-expanded", "true");
  });

  it("reads suites that ran no checks as incomplete, not as nothing applicable", async () => {
    // Zero checks establishes nothing, so the SDK scores it incomplete.
    setupSuccessfulRunMocks();

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    expect(
      screen.getByText("Incomplete. No check finished, so there is no score."),
    ).toBeInTheDocument();
  });

  it("opens on the first-run prompt for an HTTP server", () => {
    render(<ConformanceTab server={createHttpServer()} />);

    expect(
      screen.getByRole("heading", { name: "Conformance" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Run your first conformance check"),
    ).toBeInTheDocument();
    // The header's Run and the prompt's Run.
    expect(screen.getAllByRole("button", { name: RUN_LABEL })).toHaveLength(2);
    // Suites appear only once a run starts.
    expect(screen.queryByText(SUITE_COPY.protocol.description)).toBeNull();
  });

  it("moves between Overview and History with the arrow keys", async () => {
    const user = userEvent.setup();
    render(
      <ConformanceTab
        server={createHttpServer()}
        history={<p>History table</p>}
      />,
    );

    const overview = screen.getByRole("tab", { name: "Overview" });
    const history = screen.getByRole("tab", { name: "History" });
    // Roving focus: only the active tab is in the tab order.
    expect(overview).toHaveAttribute("tabindex", "0");
    expect(history).toHaveAttribute("tabindex", "-1");
    expect(screen.getByRole("tabpanel")).toHaveAttribute(
      "aria-labelledby",
      overview.id,
    );

    overview.focus();
    await user.keyboard("{ArrowRight}");

    expect(history).toHaveFocus();
    expect(history).toHaveAttribute("aria-selected", "true");
    expect(history).toHaveAttribute(
      "aria-controls",
      "conformance-panel-history",
    );
    expect(overview).not.toHaveAttribute("aria-controls");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("History table");

    // Wraps around at either end.
    await user.keyboard("{ArrowRight}");
    expect(overview).toHaveFocus();
  });

  it("opens the run when a run starts from History", async () => {
    setupSuccessfulRunMocks();
    render(
      <ConformanceTab
        server={createHttpServer()}
        history={<p>History table</p>}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "History" }));
    expect(screen.getByRole("tabpanel")).toHaveTextContent("History table");

    // On History only the header offers Run.
    await clickRun();

    // The run's own header, whose Back leads to History.
    expect(screen.getByTestId("conformance-run-back")).toHaveTextContent(
      "Conformance History",
    );
    expect(screen.queryByRole("button", { name: "History" })).toBeNull();
    expect(screen.queryByText("History table")).toBeNull();
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
  });

  it("keeps the URL on the tab, so a refresh after Run lands on the run", async () => {
    setupSuccessfulRunMocks();
    // Arrived from a run's page, which links back with `?view=history`.
    window.history.replaceState(null, "", "/conformance?view=history");
    render(
      <ConformanceTab
        server={createHttpServer()}
        history={<p>History table</p>}
      />,
    );
    expect(screen.getByRole("tab", { name: "History" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await runToCompletion();
    expect(window.location.search).toBe("");

    // The run started from History, so Back goes there.
    fireEvent.click(screen.getByTestId("conformance-run-back"));
    expect(window.location.search).toBe("?view=history");
    expect(screen.getByRole("tab", { name: "History" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // The sidebar's plain `/conformance` link: the page follows the address.
    act(() => {
      window.history.pushState({}, "", "/conformance");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("stays on History when Run has no server to run", async () => {
    const info = vi.spyOn(toast, "info");
    // A selection the page does not offer: Run asks for a server instead.
    render(
      <ConformanceTab
        server={createHttpServer({ name: "removed" })}
        servers={[]}
        onSelectServer={vi.fn()}
        history={<p>History table</p>}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "History" }));

    await clickRun();
    expect(
      screen.getByText("Add a server to run conformance checks."),
    ).toBeInTheDocument();
    expect(info).not.toHaveBeenCalled();
    expect(mockRunProtocol).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("tab", { name: "History" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    info.mockRestore();
  });

  it("opens the setup steps on arrival with ?setup=1", () => {
    window.history.replaceState(null, "", "/conformance?setup=1");
    render(
      <ConformanceTab
        server={createHttpServer({ name: "removed" })}
        servers={[]}
        onSelectServer={vi.fn()}
      />,
    );
    expect(
      screen.getByText("Add a server to run conformance checks."),
    ).toBeInTheDocument();
    expect(mockRunProtocol).not.toHaveBeenCalled();
    expect(window.location.search).toBe("");
  });

  it("asks for a server instead of running when none is selected", async () => {
    const info = vi.spyOn(toast, "info");
    render(<ConformanceTab server={null} />);

    expect(
      screen.getByText("Run your first conformance check"),
    ).toBeInTheDocument();
    await clickRun();

    expect(info).toHaveBeenCalledWith(
      "Add a server to run conformance checks.",
    );
    expect(mockRunProtocol).not.toHaveBeenCalled();
    info.mockRestore();
  });

  it("picks the first connected server when nothing usable is selected", () => {
    const onSelectServer = vi.fn();
    const servers = [
      createHttpServer({ name: "alpha" }),
      createHttpServer({ name: "beta" }),
    ];
    render(
      <ConformanceTab
        server={null}
        servers={servers}
        onSelectServer={onSelectServer}
      />,
    );
    expect(onSelectServer).toHaveBeenCalledWith("alpha");
  });

  it("returns to the server last selected here when it is still connected", () => {
    window.localStorage.setItem("mcpjam.conformance.lastServer.v1", "beta");
    const onSelectServer = vi.fn();
    // A selection that is not connected is not one this page can run.
    render(
      <ConformanceTab
        server={createHttpServer({ name: "gamma" })}
        servers={[
          createHttpServer({ name: "alpha" }),
          createHttpServer({ name: "beta" }),
        ]}
        onSelectServer={onSelectServer}
      />,
    );
    expect(onSelectServer).toHaveBeenCalledWith("beta");
  });

  it("treats a selection the page no longer offers as no server", async () => {
    const info = vi.spyOn(toast, "info");
    // The selected server was removed and the project has no other.
    render(
      <ConformanceTab
        server={createHttpServer({ name: "gamma" })}
        servers={[]}
        onSelectServer={vi.fn()}
      />,
    );

    await clickRun();

    // Run opens the setup steps, which say what is missing.
    expect(
      screen.getByText("Add a server to run conformance checks."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(info).not.toHaveBeenCalled();
    expect(mockRunProtocol).not.toHaveBeenCalled();
    info.mockRestore();
  });

  it("keeps a run in flight when its server is removed, but blocks a new one", async () => {
    const pending = deferred<{
      success: true;
      result: MCPConformanceResult;
    }>();
    setupSuccessfulRunMocks();
    mockRunProtocol.mockReturnValue(pending.promise);
    const onSelectServer = vi.fn();
    const server = createHttpServer({ name: "alpha" });
    const { rerender } = render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={onSelectServer}
      />,
    );
    await clickRun();
    await screen.findByText(/Running \d+ checks/);

    // The server is removed mid-run and the project has no other.
    rerender(
      <ConformanceTab
        server={server}
        servers={[]}
        onSelectServer={onSelectServer}
      />,
    );
    pending.resolve({ success: true, result: createProtocolResult() });
    await waitFor(() => {
      expect(within(suiteHeader("protocol")).getByText("PASSED")).toBeDefined();
    });

    const info = vi.spyOn(toast, "info");
    mockRunProtocol.mockClear();
    // Run again runs this server directly, which the page no longer offers.
    await clickRun();
    expect(info).toHaveBeenCalledWith(
      "Add a server to run conformance checks.",
    );
    expect(mockRunProtocol).not.toHaveBeenCalled();
    info.mockRestore();
  });

  it("stays on a reconnecting selection while another server is connected", () => {
    window.localStorage.setItem("mcpjam.conformance.lastServer.v1", "alpha");
    const onSelectServer = vi.fn();
    render(
      <ConformanceTab
        server={createHttpServer({
          name: "alpha",
          connectionStatus: "connecting",
        })}
        servers={[createHttpServer({ name: "beta" })]}
        onSelectServer={onSelectServer}
      />,
    );

    expect(onSelectServer).not.toHaveBeenCalled();
    expect(
      window.localStorage.getItem("mcpjam.conformance.lastServer.v1"),
    ).toBe("alpha");
  });

  it("keeps a connected selection and remembers it", () => {
    const onSelectServer = vi.fn();
    render(
      <ConformanceTab
        server={createHttpServer({ name: "beta" })}
        servers={[
          createHttpServer({ name: "alpha" }),
          createHttpServer({ name: "beta" }),
        ]}
        onSelectServer={onSelectServer}
      />,
    );
    expect(onSelectServer).not.toHaveBeenCalled();
    expect(
      window.localStorage.getItem("mcpjam.conformance.lastServer.v1"),
    ).toBe("beta");
  });

  it("prefers a connected server over the first when nothing is remembered", () => {
    const onSelectServer = vi.fn();
    render(
      <ConformanceTab
        server={null}
        servers={[
          createHttpServer({ name: "alpha", connectionStatus: "disconnected" }),
          createHttpServer({ name: "beta" }),
        ]}
        onSelectServer={onSelectServer}
      />,
    );
    expect(onSelectServer).toHaveBeenCalledWith("beta");
  });

  it("opens the setup steps from Run, and Cancel goes back without running", () => {
    const server = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
      />,
    );

    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);

    expect(
      screen.getByRole("heading", { name: "Check for conformance" }),
    ).toBeInTheDocument();
    const steps = screen.getByRole("list", { name: "Conformance setup" });
    expect(
      within(steps).getByText("Choose server and protocol"),
    ).toBeInTheDocument();
    expect(within(steps).getByText("Select what to test")).toBeInTheDocument();
    // The page's server comes preselected, on the negotiated version.
    expect(screen.getByRole("button", { name: SERVER_FIELD })).toHaveTextContent(
      "alpha",
    );
    expect(
      screen.getByRole("combobox", { name: "Select protocol version" }),
    ).toHaveTextContent("Protocol · Auto");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      screen.getByText("Run your first conformance check"),
    ).toBeInTheDocument();
    expect(mockRunProtocol).not.toHaveBeenCalled();
  });
});
