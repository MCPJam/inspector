import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  mockRunProtocol,
  mockRunTasks,
  mockStartOAuth,
  mockListTools,
  createOAuthResult,
  setupSuccessfulRunMocks,
  continueSetup,
  runToCompletion,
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
import type { ConformanceResult as OAuthConformanceResult } from "@mcpjam/sdk";
import { toast } from "@/lib/toast";
import { oauthCatalog } from "../conformance-catalogs";
import { ConformanceTab } from "../ConformanceTab";
import { RUN_LABEL } from "../ConformancePageChrome";

beforeEach(resetPanelTest);

describe("ConformanceTab", () => {
  // The page writes the active tab to `?view=`; start each test without it.
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("scores the required OAuth checks except those the user unchecks", async () => {
    const left = oauthCatalog()[0]!;
    const httpsTitle = "Authorization Server Endpoints Use HTTPS";
    const code = oauthCatalog().find((entry) =>
      entry.id === "oauth_authorization_response_single_code"
    )!;
    setupSuccessfulRunMocks({
      oauth: createOAuthResult({
        passed: false,
        outcome: "failed",
        steps: [
          {
            step: left.id as OAuthConformanceResult["steps"][number]["step"],
            title: left.title,
            summary: "…",
            status: "failed",
            durationMs: 1,
            logs: [],
            httpAttempts: [],
            error: { message: "profile shape is wrong" },
          },
          {
            step: "oauth_as_endpoints_https",
            title: httpsTitle,
            summary: "…",
            status: "failed",
            durationMs: 1,
            logs: [],
            httpAttempts: [],
            error: { message: "metadata URL must use HTTPS" },
          },
          {
            step: "oauth_token_format",
            title: "Token Format",
            summary: "…",
            status: "passed",
            durationMs: 1,
            logs: [],
            httpAttempts: [],
          },
          {
            step: "oauth_authorization_response_single_code",
            title: code.title,
            summary: "…",
            status: "failed",
            durationMs: 1,
            logs: [],
            httpAttempts: [],
          },
        ],
      }),
    });
    const alpha = createHttpServer({ name: "alpha" });
    const onSaveServerDefaults = vi.fn(async () => {});
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onSaveServerDefaults={onSaveServerDefaults}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();
    const scorableCount = oauthCatalog().length;
    // The insufficient scope check waits on its tool and scope.
    expect(screen.getByRole("button", {
      name: new RegExp(`^OAuth.*${scorableCount - 1}/${scorableCount} checks selected$`),
    })).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: /^OAuth.*checks selected$/ }),
    );
    expect(screen.getByText(httpsTitle)).toBeVisible();
    expect(
      screen.queryByText("Runs with OAuth without counting toward the score."),
    ).toBeNull();
    for (const title of [httpsTitle, code.title, "Authorization Response iss"]) {
      expect(screen.getByRole("checkbox", { name: "Run " + title })).toBeChecked();
    }
    fireEvent.click(
      screen.getByRole("checkbox", { name: `Run ${left.title}` }),
    );
    fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));

    // Saved with the server's defaults, and the flow still ran.
    expect(onSaveServerDefaults).toHaveBeenCalledWith(
      "alpha",
      expect.objectContaining({ oauthUnscored: [left.id] }),
      {},
    );
    await waitFor(() => expect(mockStartOAuth).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
    );

    fireEvent.click(suiteHeader("oauth"));
    for (const title of [httpsTitle, code.title]) {
      const checkedRow = screen.getByText(title).closest("button")!;
      expect(within(checkedRow).queryByText("unscored")).toBeNull();
    }
    const row = screen.getByText(left.title).closest("button")!;
    expect(within(row).getByText("unscored")).toBeInTheDocument();
    // Its failure is reported, not counted: grey, not red. It shows once open.
    expect(within(row).queryByText("profile shape is wrong")).toBeNull();
    fireEvent.click(row);
    const message = screen.getByText("profile shape is wrong");
    expect(message).toHaveClass("text-muted-foreground");
    expect(message).not.toHaveClass("text-red-600");
    expect(within(suiteHeader("oauth")).getByText("FAILED")).toBeInTheDocument();
  });

  it("starts step 2 from the server's default checks", async () => {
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

    expect(screen.getByRole("checkbox", { name: "Run Tasks" })).toHaveAttribute(
      "data-state",
      "unchecked",
    );
    expect(screen.getByRole("checkbox", { name: "Run OAuth" })).toHaveAttribute(
      "data-state",
      "unchecked",
    );
    expect(
      screen.getByRole("checkbox", { name: "Run Protocol" }),
    ).toHaveAttribute("data-state", "indeterminate");
  });

  it("saves the checks picked for a run as defaults, and Settings opens on them", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const onSaveServerDefaults = vi.fn(async () => {});
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onSaveServerDefaults={onSaveServerDefaults}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();
    fireEvent.click(screen.getByRole("checkbox", { name: "Run Tasks" }));
    fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));

    expect(onSaveServerDefaults).toHaveBeenCalledWith(
      "alpha",
      expect.objectContaining({ tasks: [] }),
      {},
    );
    await screen.findByRole("button", { name: /^(Run again|Running\.\.\.)$/ });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
    );

    // The checks that still need a tool stay picked in the defaults, so they
    // run once a tool is set.
    expect(onSaveServerDefaults.mock.calls[0]![1].protocol).toBeUndefined();

    // The saved row has not come back yet: Settings shows the run's picks.
    // Its protocol checks that need a tool show unchecked, so the suite's box
    // shows a dash: every check picked, not every one able to run.
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await waitFor(() => expect(screen.queryByText("Counting checks")).toBeNull());
    expect(screen.getByRole("checkbox", { name: "Run Tasks" })).toHaveAttribute(
      "data-state",
      "unchecked",
    );
    expect(
      screen.getByRole("checkbox", { name: "Run Protocol" }),
    ).toHaveAttribute("data-state", "indeterminate");
    expect(
      screen.getByRole("button", { name: /^Protocol.*checks selected$/ }),
    ).not.toHaveTextContent(/(^|\D)0\/\d+ checks selected/);
  });

  it("runs again with the checks changed in Settings", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const { rerender } = render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onSaveServerDefaults={vi.fn(async () => {})}
      />,
    );
    await runToCompletion();
    expect(mockRunTasks).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Run Tasks" }));
    rerender(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onSaveServerDefaults={vi.fn(async () => {})}
        serverDefaults={{ alpha: { tasks: [], tasksAdvice: [] } }}
        history={<p>History table</p>}
      />,
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Back" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    // Run again picks up the change before the save comes back.
    await runToCompletion();
    expect(mockRunProtocol).toHaveBeenCalledTimes(2);
    expect(mockRunTasks).toHaveBeenCalledTimes(1);
    expect(screen.getByText("NOT SELECTED")).toBeInTheDocument();
  });

  it("rolls a Settings change back when its save fails", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const onSaveServerDefaults = vi.fn(async () => {});
    const error = vi.spyOn(toast, "error");
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onSaveServerDefaults={onSaveServerDefaults}
      />,
    );
    await runToCompletion();
    expect(mockRunTasks).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    });
    const settings = within(screen.getByText("Default Checks").closest("section")!);
    const tasksBox = () => settings.getByLabelText("Run Tasks");
    const tasksHeader = () => settings.getByText("Tasks").closest("button")!;
    expect(tasksHeader()).toHaveTextContent(
      /(^|\D)[1-9]\d*\/\d+ checks selected/,
    );
    const savedCount = tasksHeader().textContent;
    expect(tasksBox()).toBePartiallyChecked();

    let rejectSave!: (error: Error) => void;
    onSaveServerDefaults.mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          rejectSave = reject;
        }),
    );
    fireEvent.click(tasksBox());
    expect(tasksBox()).toHaveAttribute("aria-checked", "false");

    // The restored editor lists tools again. Hold that request open so the
    // test can distinguish the rollback from the count becoming ready.
    let finishListing!: () => void;
    mockListTools.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishListing = () => resolve({ tools: [] });
        }),
    );
    await act(async () => {
      rejectSave(new Error("[Request ID: abc] Server Error"));
    });
    expect(error).toHaveBeenCalledWith(
      "Could not save the default checks and inputs. Try again.",
    );
    expect(tasksBox()).toBePartiallyChecked();
    expect(tasksHeader()).toHaveTextContent("Counting checks");
    await act(async () => finishListing());
    expect(tasksHeader().textContent).toBe(savedCount);

    // Run again does not use the change that was never saved.
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await runToCompletion();
    expect(mockRunTasks).toHaveBeenCalledTimes(2);
    error.mockRestore();
  }, 60_000);

  it("goes back to History when the setup steps are cancelled", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        history={<p>History table</p>}
      />,
    );
    await runToCompletion();

    fireEvent.click(screen.getByTestId("conformance-run-back"));
    fireEvent.click(screen.getByRole("tab", { name: "History" }));
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("History table")).toBeInTheDocument();

    // Overview, after a finished run, is the page's home again.
    fireEvent.click(screen.getByRole("tab", { name: "Overview" }));
    expect(screen.queryByRole("button", { name: "Run again" })).toBeNull();
  });

  it("waits for the saved defaults before step 2", () => {
    const alpha = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        serverDefaultsLoaded={false}
        onSaveServerDefaults={vi.fn(async () => {})}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  });

  it("keeps Settings closed until the saved defaults have loaded", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const onSaveServerDefaults = vi.fn(async () => {});
    const props = {
      server: alpha,
      servers: [alpha],
      onSelectServer: vi.fn(),
      onSaveServerDefaults,
      serverDefaults: { alpha: { tasks: [] } },
    };
    const { rerender } = render(<ConformanceTab {...props} />);
    await runToCompletion();
    // The setup's run saved its picks; only what follows counts here.
    onSaveServerDefaults.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(
      screen.getByRole("heading", { name: "alpha Conformance Settings" }),
    ).toBeInTheDocument();

    // The defaults reload: Settings would start from "everything" and a
    // change would save over them, so it closes and cannot be opened.
    rerender(<ConformanceTab {...props} serverDefaultsLoaded={false} />);
    expect(
      screen.queryByRole("heading", { name: "alpha Conformance Settings" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Settings" })).toBeDisabled();
    expect(onSaveServerDefaults).not.toHaveBeenCalled();

    // Loaded again: it comes back on the saved defaults.
    rerender(<ConformanceTab {...props} serverDefaultsLoaded />);
    expect(screen.getByRole("checkbox", { name: "Run Tasks" })).toHaveAttribute(
      "data-state",
      "unchecked",
    );
  });

  it("keeps at least one check in Settings", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const onSaveServerDefaults = vi.fn(async () => {});
    const error = vi.spyOn(toast, "error");
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onSaveServerDefaults={onSaveServerDefaults}
      />,
    );
    await runToCompletion();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await waitFor(() => expect(screen.queryByText("Counting checks")).toBeNull());
    onSaveServerDefaults.mockClear();

    for (const suite of ["Protocol", "Apps", "Tasks", "OAuth"]) {
      fireEvent.click(screen.getByRole("checkbox", { name: `Run ${suite}` }));
    }

    // The last box would leave nothing to run: refused, not saved.
    expect(error).toHaveBeenCalledWith("Keep at least one check selected.");
    expect(onSaveServerDefaults).toHaveBeenCalledTimes(3);
    // Still all picked; the dash is the scope check waiting on its input.
    expect(screen.getByRole("checkbox", { name: "Run OAuth" })).toHaveAttribute(
      "data-state",
      "indeterminate",
    );
    error.mockRestore();
  });

  it("opens step 2 on the Settings defaults, not the last run's picks", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const props = { server: alpha, servers: [alpha], onSelectServer: vi.fn(), onSaveServerDefaults: vi.fn(async () => {}), history: <p>History table</p> };
    const { rerender } = render(
      <ConformanceTab
        {...props}
      />,
    );
    await runToCompletion();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Run Tasks" }));
    rerender(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onSaveServerDefaults={vi.fn(async () => {})}
        serverDefaults={{ alpha: { tasks: [], tasksAdvice: [] } }}
        history={<p>History table</p>}
      />,
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Back" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    // From History, Run opens the setup steps again.
    fireEvent.click(screen.getByTestId("conformance-run-back"));
    fireEvent.click(screen.getByRole("tab", { name: "History" }));
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();

    expect(screen.getByRole("checkbox", { name: "Run Tasks" })).toHaveAttribute(
      "data-state",
      "unchecked",
    );
  });

  it("opens a server's Settings from the run, saves each change, and keeps the run", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const onSaveServerDefaults = vi.fn(async () => {});
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onSaveServerDefaults={onSaveServerDefaults}
      />,
    );
    await runToCompletion();

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(
      screen.getByRole("heading", { name: "alpha Conformance Settings" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Default Checks")).toBeInTheDocument();
    // Counts read "picked of total" here.
    expect(
      screen.getByRole("button", { name: /^OAuth.*checks selected$/ }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "Run OAuth" }));
    expect(onSaveServerDefaults).toHaveBeenCalledWith(
      "alpha",
      expect.objectContaining({
        oauth: false,
      }),
      {},
    );

    // Back to the run, which is still there.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Back" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled();
  });
});
