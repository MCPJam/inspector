import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  enabledFlags,
  mockRunProtocol,
  mockRunTasks,
  mockStartOAuth,
  setupSuccessfulRunMocks,
  clickRun,
  continueSetup,
  createHttpServer,
  createRunListItem,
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
import type { ConformanceDefaults } from "@/hooks/use-conformance-server-data";
import {
  checkConformanceConnection,
} from "@/lib/apis/conformance-connection-api";
import { toast } from "@/lib/toast";
import { ConformanceTab } from "../ConformanceTab";
import { RUN_LABEL } from "../ConformancePageChrome";
import { deferred } from "@mcpjam/testing/unit";

beforeEach(resetPanelTest);

describe("ConformanceTab", () => {
  // The page writes the active tab to `?view=`; start each test without it.
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("lists servers with runs, and Run goes straight to a run with their defaults", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const onSelectServer = vi.fn();
    const onViewRun = vi.fn();
    const lastRun = {
      _id: "run_9",
      projectId: "proj_1",
      targetKind: "server",
      targetKey: "server:srv_1",
      serverId: "srv_1",
      source: "ui",
      verification: "mcpjam_verified" as const,
      status: "completed",
      outcome: "passed" as const,
      incompleteReason: null,
      score: 100,
      applicable: 22,
      passed: 22,
      failed: 0,
      couldNotRun: 0,
      requestedSuites: ["protocol"],
      protocolVersion: null,
      actorLabel: null,
      ciMetadata: null,
      createdAt: Date.UTC(2026, 9, 28, 12),
      completedAt: null,
      durationMs: null,
      sharingEnabled: false,
    };
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={onSelectServer}
        lastRuns={{ alpha: lastRun }}
        onViewRun={onViewRun}
        serverDefaults={{ alpha: { tasks: [], oauth: false } }}
      />,
    );

    const card = screen.getByRole("list", { name: "Servers" });
    expect(card).toHaveTextContent("alpha");
    expect(card).toHaveTextContent("Protocol · Auto");
    expect(card).toHaveTextContent(/Last run/);
    expect(
      within(card).getByRole("img", { name: "100%. 22 passed of 22" }),
    ).toBeInTheDocument();
    expect(card).toHaveTextContent("100%");
    expect(card).not.toHaveTextContent("22/22");

    fireEvent.click(
      within(card).getByRole("button", { name: "View last run" }),
    );
    expect(onViewRun).toHaveBeenCalledWith("run_9");

    // No setup steps: it runs with the server's default checks.
    fireEvent.click(within(card).getByRole("button", { name: "Run alpha" }));
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
    expect(mockRunTasks).not.toHaveBeenCalled();
    expect(mockStartOAuth).not.toHaveBeenCalled();
  });

  it("runs the protocol revision chosen on an Overview card with saved checks", async () => {
    const user = userEvent.setup();
    setupSuccessfulRunMocks();
    const server = createHttpServer({ name: "alpha" });
    const load = vi.fn(async () => ({
      selection: { protocol: ["ping" as const], apps: [], tasks: [], oauth: false },
      inputs: {},
    }));
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
        lastRuns={{ alpha: createRunListItem("srv_a") }}
        onViewRun={vi.fn()}
        onLoadServerDefaults={load}
      />,
    );
    await user.click(
      screen.getByRole("combobox", { name: "Protocol version for alpha" }),
    );
    await user.click(screen.getByRole("option", { name: "2025-03-26" }));
    await user.click(screen.getByRole("button", { name: "Run alpha" }));

    expect(load).toHaveBeenCalledWith("alpha");
    expect(checkConformanceConnection).toHaveBeenCalledExactlyOnceWith(
      "alpha",
      "2025-03-26",
    );
    await waitFor(() =>
      expect(mockRunProtocol).toHaveBeenCalledWith(
        "alpha",
        expect.objectContaining({
          checkIds: ["ping"],
          protocolVersion: "2025-03-26",
        }),
      ),
    );
  });

  it.each([false, true])("opens checks for a new protocol input only when it is unset (saved: %s)", async (saved) => {
    const user = userEvent.setup();
    setupSuccessfulRunMocks();
    const server = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
        lastRuns={{ alpha: createRunListItem("srv_a") }}
        onViewRun={vi.fn()}
        onLoadServerDefaults={async () => ({
          selection: {
            // An input the 2025 revisions never offered. The output schema
            // check is not one any more: it runs there too.
            protocol: ["modern-logs-require-log-level"],
            protocolAdvice: [],
            apps: [],
            tasks: [],
            oauth: false,
          },
          inputs: saved ? { logProbe: { toolName: "echo" } } : {},
        })}
      />,
    );
    await user.click(
      screen.getByRole("combobox", { name: "Protocol version for alpha" }),
    );
    await user.click(screen.getByRole("option", { name: "2026-07-28" }));
    await user.click(screen.getByRole("button", { name: "Run alpha" }));

    if (!saved) {
      expect(
        await screen.findByRole("heading", { name: "Set what you'd like to test" }),
      ).toBeVisible();
      expect(mockRunProtocol).not.toHaveBeenCalled();
      const run = screen.getByRole("button", { name: RUN_LABEL });
      await waitFor(() => expect(run).toBeEnabled());
      await user.click(run);
    }
    await waitFor(() =>
      expect(mockRunProtocol).toHaveBeenCalledWith(
        "alpha",
        expect.objectContaining({
          protocolVersion: "2026-07-28",
          checkIds: ["modern-logs-require-log-level"],
        }),
      ),
    );
  });

  it("blocks Run and hides a rejected revision only on that server's Overview card", async () => {
    const user = userEvent.setup();
    const server = createHttpServer({ name: "alpha" });
    const beta = createHttpServer({ name: "beta" });
    vi.mocked(checkConformanceConnection).mockResolvedValueOnce({
      status: "unsupported",
      protocolVersion: "2026-07-28",
      supportedVersions: ["2025-11-25"],
    });
    render(
      <ConformanceTab
        server={server}
        servers={[server, beta]}
        onSelectServer={vi.fn()}
        lastRuns={{
          alpha: createRunListItem("srv_a"),
          beta: createRunListItem("srv_b"),
        }}
        onViewRun={vi.fn()}
      />,
    );
    const picker = screen.getByRole("combobox", {
      name: "Protocol version for alpha",
    });
    expect(checkConformanceConnection).not.toHaveBeenCalled();
    await user.click(picker);
    await user.click(screen.getByRole("option", { name: "2026-07-28" }));

    expect(
      await screen.findByText(
        "alpha doesn’t support 2026-07-28. Server offers: 2025-11-25.",
      ),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Run alpha" })).toBeDisabled();
    expect(mockRunProtocol).not.toHaveBeenCalled();

    await user.click(picker);
    expect(screen.queryByRole("option", { name: "2026-07-28" })).toBeNull();
    expect(screen.getByRole("option", { name: "2025-06-18" })).toBeVisible();
    await user.click(screen.getByRole("option", { name: "2025-11-25" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run alpha" })).toBeEnabled(),
    );
    await user.click(picker);
    expect(screen.queryByRole("option", { name: "2026-07-28" })).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(
      screen.getByRole("combobox", { name: "Protocol version for beta" }),
    );
    expect(screen.getByRole("option", { name: "2026-07-28" })).toBeVisible();
  });

  it.each([
    {
      version: "2025-03-26",
      protocol: ["tools-x-mcp-header-declarations-valid"],
      tasks: [],
    },
    {
      version: "2025-03-26",
      protocol: ["tools-x-mcp-header-declarations-valid"],
      tasks: ["tasks-update-ack-shape"],
    },
    { version: "2026-07-28", protocol: ["ping"], tasks: [] },
  ] as const)("keeps Overview open when saved checks do not apply ($version, $tasks)", async ({ version, protocol, tasks }) => {
    const user = userEvent.setup();
    const error = vi.spyOn(toast, "error");
    enabledFlags.delete("conformance-tasks-update-check");
    const server = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
        lastRuns={{ alpha: createRunListItem("srv_a") }}
        onViewRun={vi.fn()}
        onLoadServerDefaults={async () => ({
          selection: {
            protocol: [...protocol],
            apps: [],
            tasks: [...tasks],
            oauth: false,
          },
          inputs: {},
        })}
      />,
    );
    const picker = screen.getByRole("combobox", {
      name: "Protocol version for alpha",
    });
    await user.click(picker);
    await user.click(screen.getByRole("option", { name: version }));
    await user.click(screen.getByRole("button", { name: "Run alpha" }));

    await waitFor(() =>
      expect(error).toHaveBeenCalledWith(
        "No selected checks can run on this protocol version. Open Run conformance checks to choose checks.",
      ),
    );
    expect(picker).toBeVisible();
    expect(mockRunProtocol).not.toHaveBeenCalled();
  });

  it("shows a server's logo on its card, and initials without one", () => {
    const alpha = createHttpServer({ name: "alpha" });
    const beta = createHttpServer({ name: "beta" });
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha, beta]}
        onSelectServer={vi.fn()}
        lastRuns={{
          alpha: createRunListItem("srv_a"),
          beta: createRunListItem("srv_b"),
        }}
        onViewRun={vi.fn()}
        serverIcons={{ alpha: "https://example.test/alpha.png" }}
      />,
    );

    const [alphaCard, betaCard] = within(
      screen.getByRole("list", { name: "Servers" }),
    ).getAllByRole("listitem");
    expect(alphaCard!.querySelector("img")).toHaveAttribute(
      "src",
      "https://example.test/alpha.png",
    );
    expect(alphaCard).toHaveTextContent("Protocol · 2025-11-25");
    expect(betaCard!.querySelector("img")).toBeNull();
    expect(betaCard).toHaveTextContent("Be");
  });

  it("says which card is starting while every Run waits on its defaults", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const beta = createHttpServer({ name: "beta" });
    const defaults =
      deferred<
        import("@/hooks/use-conformance-server-data").ConformanceDefaults
      >();
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha, beta]}
        onSelectServer={vi.fn()}
        lastRuns={{
          alpha: createRunListItem("srv_a"),
          beta: createRunListItem("srv_b"),
        }}
        onViewRun={vi.fn()}
        onLoadServerDefaults={vi.fn(() => defaults.promise)}
        serverDefaults={{ alpha: {}, beta: {} }}
      />,
    );

    const list = screen.getByRole("list", { name: "Servers" });
    fireEvent.click(within(list).getByRole("button", { name: "Run alpha" }));

    const starting = within(list).getByRole("button", {
      name: "Starting alpha",
    });
    expect(starting).toBeDisabled();
    expect(starting).toHaveAttribute("aria-busy", "true");
    expect(starting).toHaveTextContent("Starting...");
    // The other card stays off, since a second Run would replace this one,
    // but it does not claim to be starting.
    const other = within(list).getByRole("button", { name: "Run beta" });
    expect(other).toBeDisabled();
    expect(other).not.toHaveAttribute("aria-busy");
    expect(other).toHaveTextContent(/^Run$/);

    await act(async () => defaults.resolve({ selection: {}, inputs: {} }));
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
  });

  it("keeps the card starting while its run connects the server", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({
      name: "alpha",
      connectionStatus: "disconnected",
    });
    const beta = createHttpServer({ name: "beta" });
    const connected = deferred<"ready">();
    const onConnectServer = vi.fn(() => connected.promise);
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha, beta]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
        lastRuns={{
          alpha: createRunListItem("srv_a"),
          beta: createRunListItem("srv_b"),
        }}
        onViewRun={vi.fn()}
        onLoadServerDefaults={vi.fn(async () => ({
          selection: {},
          inputs: {},
        }))}
        serverDefaults={{ alpha: {}, beta: {} }}
      />,
    );

    fireEvent.click(
      within(screen.getByRole("list", { name: "Servers" })).getByRole(
        "button",
        { name: "Run alpha" },
      ),
    );

    // The defaults are in and the run is connecting alpha: the card still
    // says which one is starting. The run view mounted anew, so the list is
    // looked up again.
    await waitFor(() => expect(onConnectServer).toHaveBeenCalled());
    const starting = await waitFor(() =>
      within(screen.getByRole("list", { name: "Servers" })).getByRole(
        "button",
        { name: "Starting alpha" },
      ),
    );
    const list = screen.getByRole("list", { name: "Servers" });
    expect(starting).toBeDisabled();
    expect(starting).toHaveTextContent("Starting...");
    // alpha still reports "disconnected" here; the other Run stays off anyway,
    // since it would replace the run that is connecting.
    const other = within(list).getByRole("button", { name: "Run beta" });
    expect(other).toBeDisabled();
    expect(other).toHaveTextContent(/^Run$/);

    await act(async () => connected.resolve("ready"));
  });

  it("shows progress, not a score, until the run finishes", async () => {
    setupSuccessfulRunMocks();
    // Protocol never answers: the run stays going.
    mockRunProtocol.mockReturnValue(new Promise(() => {}));
    const alpha = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
      />,
    );
    await clickRun();

    expect(
      await screen.findByText(
        /^Running conformance checks\. \d of 4 suites done\.$/,
      ),
    ).toBeInTheDocument();
    // Apps and Tasks finished, yet no headline number claims a result.
    await waitFor(() => expect(mockRunTasks).toHaveBeenCalled());
    expect(screen.queryByText(/^\d+\/\d+ · partial$/)).toBeNull();
    expect(screen.queryByText("Conformant.")).toBeNull();
  });

  it("counts only the suites the run covers in its progress", async () => {
    setupSuccessfulRunMocks();
    mockRunProtocol.mockReturnValue(new Promise(() => {}));
    const alpha = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        serverDefaults={{ alpha: { tasks: [], oauth: false } }}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();
    fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));

    // Tasks and OAuth are left out: two suites, Apps done, Protocol going.
    expect(
      await screen.findByText(
        "Running conformance checks. 1 of 2 suites done.",
      ),
    ).toBeInTheDocument();
  });

  it("goes back to the server list from the run's Back", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const lastRun = {
      _id: "run_9",
      projectId: "proj_1",
      targetKind: "server",
      targetKey: "server:srv_1",
      serverId: "srv_1",
      source: "ui",
      verification: "mcpjam_verified" as const,
      status: "completed",
      outcome: "passed" as const,
      incompleteReason: null,
      score: 100,
      applicable: 22,
      passed: 22,
      failed: 0,
      couldNotRun: 0,
      requestedSuites: ["protocol"],
      protocolVersion: null,
      actorLabel: null,
      ciMetadata: null,
      createdAt: Date.UTC(2026, 9, 28, 12),
      completedAt: null,
      durationMs: null,
      sharingEnabled: false,
    };
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        history={<p>History table</p>}
        lastRuns={{ alpha: lastRun }}
        onViewRun={vi.fn()}
      />,
    );
    fireEvent.click(
      within(screen.getByRole("list", { name: "Servers" })).getByRole(
        "button",
        { name: "Run alpha" },
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
    );

    fireEvent.click(screen.getByTestId("conformance-run-back"));

    // The page's home, not the run it just left.
    expect(screen.getByRole("list", { name: "Servers" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Run again" })).toBeNull();
  });
});
