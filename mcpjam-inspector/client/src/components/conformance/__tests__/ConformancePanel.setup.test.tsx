import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  mockRunProtocol,
  mockRunApps,
  mockRunTasks,
  mockStartOAuth,
  setupSuccessfulRunMocks,
  continueSetup,
  runToCompletion,
  RUN_OR_AGAIN,
  SERVER_FIELD,
  serverRow,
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
import { StrictMode } from "react";
import type { ConformanceDefaults } from "@/hooks/use-conformance-server-data";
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

  it("lists each suite's checks in step 2, and Back keeps step 1's picks", async () => {
    const user = userEvent.setup();
    const server = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await user.click(
      screen.getByRole("combobox", { name: "Select protocol version" }),
    );
    await user.click(screen.getByRole("option", { name: "2026-07-28" }));
    await continueSetup();

    expect(
      screen.getByRole("heading", { name: "Set what you'd like to test" }),
    ).toBeInTheDocument();
    const oauth = screen.getByRole("button", {
      name: /^OAuth.*checks selected$/,
    });
    expect(oauth).toHaveTextContent(/\d+\/\d+ checks selected/);
    expect(oauth).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(oauth);
    expect(oauth).toHaveAttribute("aria-expanded", "true");
    // The open suite lists its checks under the same count. OAuth runs as
    // one flow, so a check's box says whether it COUNTS: unchecked, it still
    // runs, unscored.
    const count = oauth.textContent?.match(/\d+\/(\d+) checks selected/)?.[1];
    const oauthRow = oauth.parentElement!.parentElement!;
    expect(
      within(oauthRow).getByText(
        `${count} checks in this suite. They run together as one sign-in flow, so an unchecked check still runs but does not count toward the score.`,
      ),
    ).toBeInTheDocument();
    const oauthBox = within(oauthRow).getByRole("checkbox", {
      name: "Run OAuth",
    });
    // The OAuth advice has its own box, covered by the suite's.
    const issAdvice = within(oauthRow).getByRole("checkbox", {
      name: "Run Authorization Response iss",
    });
    // The insufficient scope check waits on its tool and scope: unchecked
    // and locked, so the suite's box shows a dash.
    const scopeCheck = within(oauthRow).getByRole("checkbox", {
      name: "Run Insufficient Scope Returns 403",
    });
    expect(scopeCheck).toBeDisabled();
    expect(scopeCheck).toHaveAttribute("data-state", "unchecked");
    expect(oauthBox).toHaveAttribute("data-state", "indeterminate");
    const oauthChecks = within(oauthRow)
      .getAllByRole("checkbox")
      .filter(
        (box) => box !== oauthBox && box !== issAdvice && box !== scopeCheck,
      );
    expect(oauthChecks).toHaveLength(Number(count) - 1);
    for (const box of oauthChecks) {
      expect(box).toBeEnabled();
      expect(box).toHaveAttribute("data-state", "checked");
    }
    fireEvent.click(oauthChecks[0]!);
    expect(oauthChecks[0]).toHaveAttribute("data-state", "unchecked");
    // The suite's box is checked only with every check.
    expect(oauthBox).toHaveAttribute("data-state", "unchecked");
    expect(oauth).toHaveTextContent(
      `${Number(count) - 2}/${count} checks selected`,
    );
    // The suite's box puts every check back, then leaves the flow out.
    fireEvent.click(oauthBox);
    expect(oauthChecks[0]).toHaveAttribute("data-state", "checked");
    fireEvent.click(oauthBox);
    for (const box of oauthChecks) {
      expect(box).toHaveAttribute("data-state", "unchecked");
    }
    expect(issAdvice).toHaveAttribute("data-state", "unchecked");
    expect(issAdvice).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(
      screen.getByRole("combobox", { name: "Select protocol version" }),
    ).toHaveTextContent("Protocol · 2026-07-28");
    expect(mockRunProtocol).not.toHaveBeenCalled();
  });

  it("runs only the suites and checks picked in step 2", async () => {
    setupSuccessfulRunMocks();
    const server = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();

    // Every suite starts fully picked. The Apps check that calls a UI tool
    // still waits for one, so the box shows a dash.
    const appsBox = screen.getByRole("checkbox", { name: "Run Apps" });
    expect(appsBox).toHaveAttribute("data-state", "indeterminate");

    // Leave one Apps check out: the suite's box goes unchecked, and the
    // count says how many of the suite's checks are left, without the one
    // waiting for its tool.
    const appsRow = appsBox.closest("label")!.parentElement!.parentElement!;
    const appsChecks = within(appsRow)
      .getAllByRole("checkbox")
      .filter((box) => box !== appsBox);
    const dropped = appsChecks[0]!;
    fireEvent.click(dropped);
    expect(appsBox).toHaveAttribute("data-state", "unchecked");
    expect(appsRow).toHaveTextContent(
      `${appsChecks.length - 2}/${appsChecks.length} checks selected`,
    );

    // Leave Tasks and OAuth out entirely.
    fireEvent.click(screen.getByRole("checkbox", { name: "Run Tasks" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Run OAuth" }));
    expect(screen.getByRole("checkbox", { name: "Run OAuth" })).toHaveAttribute(
      "data-state",
      "unchecked",
    );

    fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));

    await waitFor(() => expect(mockRunApps).toHaveBeenCalled());
    const appsCall = mockRunApps.mock.calls[0]!;
    expect(appsCall[0]).toBe("alpha");
    const appsIds = (appsCall[1] as { checkIds: string[] }).checkIds;
    expect(appsIds).toHaveLength(appsChecks.length - 1);
    // The whole protocol suite was picked, so it runs without a list.
    await waitFor(() =>
      expect(mockRunProtocol).toHaveBeenCalledWith("alpha", {
        runTimeoutSeconds: 300,
        remainingRunTimeoutMs: expect.any(Number),
        signal: expect.any(AbortSignal),
        protocolVersion: "2025-11-25",
      }),
    );
    expect(mockRunTasks).not.toHaveBeenCalled();
    expect(mockStartOAuth).not.toHaveBeenCalled();
    // Tasks and OAuth read as left out, not as not applicable.
    await waitFor(() =>
      expect(screen.getAllByText("NOT SELECTED")).toHaveLength(2),
    );
    expect(
      screen.getAllByText("Not selected for this run, so it is not scored."),
    ).toHaveLength(2);
  });

  it("keeps Run off in step 2 until something is picked", async () => {
    const server = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();

    for (const suite of ["Protocol", "Apps", "Tasks", "OAuth"]) {
      fireEvent.click(screen.getByRole("checkbox", { name: `Run ${suite}` }));
    }
    expect(screen.getByRole("button", { name: RUN_LABEL })).toBeDisabled();

    fireEvent.click(screen.getByRole("checkbox", { name: "Run Apps" }));
    expect(screen.getByRole("button", { name: RUN_LABEL })).toBeEnabled();
  });

  it("runs the server and version chosen in the setup steps", async () => {
    const user = userEvent.setup();
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const beta = createHttpServer({ name: "beta" });
    const onSelectServer = vi.fn();
    const { rerender } = render(
      <ConformanceTab
        server={alpha}
        servers={[alpha, beta]}
        onSelectServer={onSelectServer}
      />,
    );

    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await user.click(screen.getByRole("button", { name: SERVER_FIELD }));
    await user.click(serverRow("beta"));
    await user.click(
      screen.getByRole("combobox", { name: "Select protocol version" }),
    );
    await user.click(screen.getByRole("option", { name: "2026-07-28" }));
    await continueSetup();
    fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));

    expect(onSelectServer).toHaveBeenCalledWith("beta");
    // Nothing runs against alpha while the selection catches up.
    expect(mockRunProtocol).not.toHaveBeenCalled();
    rerender(
      <ConformanceTab
        server={beta}
        servers={[alpha, beta]}
        onSelectServer={onSelectServer}
      />,
    );
    await waitFor(() =>
      expect(mockRunProtocol).toHaveBeenCalledWith("beta", {
        runTimeoutSeconds: 300,
        remainingRunTimeoutMs: expect.any(Number),
        signal: expect.any(AbortSignal),
        protocolVersion: "2026-07-28",
      }),
    );
    expect(mockRunProtocol).toHaveBeenCalledTimes(1);
  });

  it("runs once from the setup steps under StrictMode's double mount", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    render(
      <StrictMode>
        <ConformanceTab
          server={alpha}
          servers={[alpha]}
          onSelectServer={vi.fn()}
        />
      </StrictMode>,
    );

    // The undone first mount must not cancel the run and leave every suite
    // idle: the run goes through, once.
    await runToCompletion();
    expect(mockRunProtocol).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText("PASSED").length).toBeGreaterThan(0);
  });

  it("starts the server a saved run's Run again names, with its defaults, once", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    window.history.replaceState(null, "", "/conformance?run=alpha");
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        serverDefaults={{ alpha: { tasks: [], oauth: false } }}
      />,
    );

    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalledTimes(1));
    expect(mockRunTasks).not.toHaveBeenCalled();
    expect(mockStartOAuth).not.toHaveBeenCalled();
    // Dropped, so a refresh does not run it again.
    expect(window.location.search).toBe("");
  });

  it("starts a requested run once, on the Overview, even from the History tab", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const onSelectServer = vi.fn();
    window.history.replaceState(
      null,
      "",
      "/conformance?view=history&run=alpha",
    );
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={onSelectServer}
        history={<p>History table</p>}
      />,
    );

    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalledTimes(1));
    // Started once: a second start would replace the first, which a slower
    // render lets begin, and leave behind as a cancelled run.
    expect(onSelectServer).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe("");
    expect(screen.queryByText("History table")).toBeNull();
  });

  it("waits for shared defaults before a saved rerun and sends its inputs once", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const defaults =
      deferred<
        import("@/hooks/use-conformance-server-data").ConformanceDefaults
      >();
    const load = vi.fn(() => defaults.promise);
    window.history.replaceState(
      null,
      "",
      "/conformance?view=history&run=alpha",
    );
    render(
      <StrictMode>
        <ConformanceTab
          server={alpha}
          servers={[alpha]}
          onSelectServer={vi.fn()}
          onLoadServerDefaults={load}
          history={<p>History</p>}
        />
      </StrictMode>,
    );
    expect(mockRunProtocol).not.toHaveBeenCalled();
    await act(async () =>
      defaults.resolve({
        selection: {
          protocol: ["ping"],
          apps: [],
          tasks: ["tasks-update-ack-shape"],
          oauth: false,
        },
        inputs: {
          tasksProbe: {
            toolName: "job",
            arguments: { count: 2 },
            inputResponses: { confirm: true },
          },
        },
      }),
    );
    await waitFor(() =>
      expect(mockRunTasks).toHaveBeenCalledWith("alpha", {
        runTimeoutSeconds: 300,
        remainingRunTimeoutMs: expect.any(Number),
        signal: expect.any(AbortSignal),
        checkIds: ["tasks-update-ack-shape"],
        protocolVersion: "2025-11-25",
        toolName: "job",
        toolArguments: { count: 2 },
        inputResponses: { confirm: true },
      }),
    );
    expect(mockRunProtocol).toHaveBeenCalledTimes(1);
    expect(mockRunTasks).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe("");
  });

  it.each(["success", "failure"])(
    "ignores a stale defaults %s after switching setup servers",
    async (outcome) => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      const alpha = createHttpServer({ name: "alpha" });
      const beta = createHttpServer({ name: "beta" });
      const defaults =
        deferred<
          import("@/hooks/use-conformance-server-data").ConformanceDefaults
        >();
      const load = vi.fn((name: string) =>
        name === "alpha"
          ? defaults.promise
          : Promise.resolve({
              selection: {
                protocol: [],
                apps: [],
                tasks: ["tasks-update-ack-shape"],
                oauth: false,
              },
              inputs: {
                tasksProbe: {
                  toolName: "beta-job",
                  arguments: { count: 2 },
                  inputResponses: { confirm: true },
                },
              },
            }),
      );
      const onSelectServer = vi.fn();
      const props = {
        servers: [alpha, beta],
        onSelectServer,
        onLoadServerDefaults: load,
      };
      const { rerender } = render(<ConformanceTab server={alpha} {...props} />);
      fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
      await continueSetup();
      expect(load).toHaveBeenCalledWith("alpha");
      await user.click(screen.getByRole("button", { name: SERVER_FIELD }));
      await user.click(serverRow("beta"));
      await act(async () => {
        if (outcome === "failure") defaults.reject(new Error("offline"));
        else
          defaults.resolve({
            selection: { tasks: [], oauth: false },
            inputs: { tasksProbe: { toolName: "alpha-job" } },
          });
      });
      await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
      expect(screen.queryByRole("alert")).toBeNull();
      expect(mockRunProtocol).not.toHaveBeenCalled();
      expect(mockRunTasks).not.toHaveBeenCalled();
      await continueSetup();
      await waitFor(() => expect(load).toHaveBeenLastCalledWith("beta"));
      fireEvent.click(await screen.findByRole("button", { name: RUN_LABEL }));
      expect(onSelectServer).toHaveBeenCalledWith("beta");
      rerender(<ConformanceTab server={beta} {...props} />);
      await waitFor(() =>
        expect(mockRunTasks).toHaveBeenCalledWith("beta", {
        runTimeoutSeconds: 300,
        remainingRunTimeoutMs: expect.any(Number),
        signal: expect.any(AbortSignal),
          checkIds: ["tasks-update-ack-shape"],
          protocolVersion: "2025-11-25",
          toolName: "beta-job",
          toolArguments: { count: 2 },
          inputResponses: { confirm: true },
        }),
      );
      expect(mockRunProtocol).not.toHaveBeenCalled();
      expect(mockRunTasks).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps the selected suites when an unsaved server runs again", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const load = vi.fn();
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        isSavedServer={() => false}
        onLoadServerDefaults={load}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();
    for (const suite of ["Apps", "Tasks", "OAuth"]) {
      fireEvent.click(
        await screen.findByRole("checkbox", { name: `Run ${suite}` }),
      );
    }
    fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalledTimes(2));
    expect(mockRunApps).not.toHaveBeenCalled();
    expect(mockRunTasks).not.toHaveBeenCalled();
    expect(mockStartOAuth).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });

  it("keeps setup edits as a draft until Run and discards them on Cancel", async () => {
    const alpha = createHttpServer({ name: "alpha" });
    const save = vi.fn();
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onLoadServerDefaults={vi.fn(async () => ({
          selection: {},
          inputs: {},
        }))}
        onSaveServerDefaults={save}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Run Tasks" }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(save).not.toHaveBeenCalled();
    expect(mockRunProtocol).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Run again" })).toBeNull();
  });

  it("does not run with guessed defaults after a failed read and offers Retry", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({
        selection: { tasks: [], oauth: false },
        inputs: {},
      });
    window.history.replaceState(null, "", "/conformance?run=alpha");
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onLoadServerDefaults={load}
      />,
    );
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load your saved inputs. Try again.",
    );
    for (const button of screen.getAllByRole("button", { name: RUN_OR_AGAIN }))
      expect(button).toBeDisabled();
    expect(mockRunProtocol).not.toHaveBeenCalled();
    fireEvent.click(retry);
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalledTimes(1));
    expect(mockRunTasks).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("blocks Run again after an input load error and recovers through Retry", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const defaults = { selection: { tasks: [], oauth: false }, inputs: {} };
    const load = vi
      .fn()
      .mockResolvedValueOnce(defaults)
      .mockRejectedValueOnce(new Error("bad saved inputs"))
      .mockResolvedValue(defaults);
    window.history.replaceState(null, "", "/conformance?run=alpha");
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onLoadServerDefaults={load}
      />,
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("button", { name: "Run again" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load your saved inputs. Try again.",
    );
    expect(mockRunProtocol).toHaveBeenCalledTimes(1);
    fireEvent.click(retry);
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps other servers runnable after a defaults read fails", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const beta = createHttpServer({ name: "beta" });
    const betaDefaults =
      deferred<
        import("@/hooks/use-conformance-server-data").ConformanceDefaults
      >();
    const load = vi.fn(async (name: string) => {
      if (name === "alpha") throw new Error("offline");
      return betaDefaults.promise;
    });
    const props = {
      servers: [alpha, beta],
      onSelectServer: vi.fn(),
      onLoadServerDefaults: load,
      lastRuns: {
        alpha: createRunListItem("srv_a"),
        beta: createRunListItem("srv_b"),
      },
      onViewRun: vi.fn(),
    };
    const { rerender } = render(<ConformanceTab server={alpha} {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Run alpha" }));
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("button", { name: "Run alpha" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Run beta" })).toBeEnabled();
    for (const button of screen.getAllByRole("button", { name: RUN_LABEL }))
      expect(button).toBeDisabled();
    fireEvent.click(retry);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await screen.findByRole("button", { name: "Retry" });
    expect(load.mock.calls.map(([name]) => name)).toEqual(["alpha", "alpha"]);
    expect(mockRunProtocol).not.toHaveBeenCalled();

    rerender(<ConformanceTab server={beta} {...props} />);
    for (const button of screen.getAllByRole("button", { name: RUN_LABEL }))
      expect(button).toBeEnabled();
    expect(screen.getByRole("button", { name: "Run alpha" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Run beta" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Run beta" }));
    expect(load).toHaveBeenLastCalledWith("beta");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Run alpha" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Starting beta" }),
    ).toBeDisabled();
    await act(async () =>
      betaDefaults.resolve({
        selection: { protocol: ["ping"], apps: [], tasks: [], oauth: false },
        inputs: {},
      }),
    );
    await waitFor(() =>
      expect(mockRunProtocol).toHaveBeenCalledWith(
        "beta",
        expect.objectContaining({ checkIds: ["ping"] }),
      ),
    );
    expect(mockRunProtocol).toHaveBeenCalledTimes(1);
    expect(mockRunApps).not.toHaveBeenCalled();
    expect(mockRunTasks).not.toHaveBeenCalled();
    expect(props.onSelectServer).toHaveBeenLastCalledWith("beta");
  });

  it("keeps Run again available when another server's defaults fail", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const beta = createHttpServer({ name: "beta" });
    const load = vi.fn(async (name: string) => {
      if (name === "alpha") throw new Error("offline");
      return { selection: { apps: [], tasks: [], oauth: false }, inputs: {} };
    });
    const props = {
      servers: [alpha, beta],
      onSelectServer: vi.fn(),
      onLoadServerDefaults: load,
    };
    window.history.replaceState(null, "", "/conformance?run=beta");
    render(<ConformanceTab server={beta} {...props} />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
    );
    expect(mockRunProtocol).toHaveBeenCalledTimes(1);
    act(() => {
      window.history.replaceState(null, "", "/conformance?run=alpha");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled();
    fireEvent.click(retry);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(3));
    await screen.findByRole("button", { name: "Retry" });
    expect(load.mock.calls.map(([name]) => name)).toEqual([
      "beta",
      "alpha",
      "alpha",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalledTimes(2));
    expect(load).toHaveBeenLastCalledWith("beta");
    expect(mockRunProtocol.mock.calls.map(([name]) => name)).toEqual([
      "beta",
      "beta",
    ]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps setup on the same screen with Retry after an input read fails", async () => {
    const alpha = createHttpServer({ name: "alpha" });
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("bad saved inputs"))
      .mockResolvedValue({ selection: {}, inputs: {} });
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onLoadServerDefaults={load}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load your saved inputs. Try again.",
    );
    expect(screen.queryByRole("button", { name: RUN_LABEL })).toBeNull();
    expect(mockRunProtocol).not.toHaveBeenCalled();
    fireEvent.click(retry);
    expect(
      await screen.findByRole("button", { name: RUN_LABEL }),
    ).toBeEnabled();
    expect(mockRunProtocol).not.toHaveBeenCalled();
  });

  it("says so, and runs nothing, when Run again names a server it does not offer", async () => {
    setupSuccessfulRunMocks();
    const info = vi.spyOn(toast, "info");
    const alpha = createHttpServer({ name: "alpha" });
    window.history.replaceState(null, "", "/conformance?run=gone");
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(info).toHaveBeenCalledWith(
        "gone is not one of this project's servers.",
      ),
    );
    expect(window.location.search).toBe("");
    expect(mockRunProtocol).not.toHaveBeenCalled();
  });
});
