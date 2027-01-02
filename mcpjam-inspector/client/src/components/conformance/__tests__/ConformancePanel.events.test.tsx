import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  enabledFlags,
  mode,
  mockRunEvents,
  mockRunProtocol,
  createProtocolResult,
  createEventsResult,
  setupSuccessfulRunMocks,
  continueSetup,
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
import type { ConformanceDefaults } from "@/hooks/use-conformance-server-data";
import { ConformanceTab } from "../ConformanceTab";
import { RUN_LABEL } from "../ConformancePageChrome";
import { deferred } from "@mcpjam/testing/unit";

beforeEach(resetPanelTest);

describe("ConformanceTab", () => {
  // The page writes the active tab to `?view=`; start each test without it.
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it.each([false, true])(
    "gates Events in setup when the flag is %s",
    async (enabled) => {
      if (enabled) enabledFlags.add("conformance-events-enabled");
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
      if (!enabled) {
        expect(screen.queryByTestId("conformance-events-section")).toBeNull();
        return;
      }
      setupSuccessfulRunMocks();
      const { loadEventsCatalog } = await import("@/lib/apis/mcp-events-api");
      vi.mocked(loadEventsCatalog).mockResolvedValueOnce({
        events: [{ name: "order", delivery: ["poll"] }],
        support: { declared: true, beta: true, handshakeObserved: true, listChanged: false },
      });
      mockRunEvents.mockRejectedValueOnce(new Error("Events test stopped"));
      fireEvent.click(screen.getByText("Events"));
      const section = within(screen.getByTestId("conformance-events-section"));
      expect(section.queryByRole("combobox", { name: "Profile" })).toBeNull();
      await waitFor(() =>
        expect(section.getByLabelText("Run Waits for a webhook")).toBeDisabled(),
      );
      // The suite's own box, and one for each rule check. The push-only and
      // SHOULD ones wait for `conformance-events-push-and-shoulds`.
      const { eventsRuleCatalog } = await import("@/test/mocks/events-rule-checks");
      expect(section.getAllByRole("checkbox", { hidden: true })).toHaveLength(
        1 + eventsRuleCatalog.filter((check) => !check.pushOrShould).length,
      );
      expect(section.queryByLabelText("Run Reads a stream")).toBeNull();
      expect(section.queryByLabelText("Run Reads a SHOULD rule")).toBeNull();
      fireEvent.click(section.getByLabelText("Run Polls for an event"));
      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() =>
        expect(mockRunEvents).toHaveBeenCalledWith(
          server.name,
          expect.objectContaining({
            profile: "beta",
            checkIds: ["events-3"],
            checkInputs: {},
          }),
        ),
      );
      // Its row says what went wrong, and the other suites run all the same.
      expect(await screen.findByText("Events test stopped")).toBeVisible();
      expect(within(suiteHeader("events")).getByText("ERROR")).toBeVisible();
      expect(mockRunEvents).toHaveBeenCalledTimes(1);
      expect(mockRunProtocol).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["push", "error"])("waits for Events discovery before Run (%s)", async outcome => {
    enabledFlags.add("conformance-events-enabled");
    enabledFlags.add("conformance-events-push-and-shoulds");
    setupSuccessfulRunMocks();
    mockRunEvents.mockResolvedValue({ success: true, result: createEventsResult() });
    const { loadEventsCatalog } = await import("@/lib/apis/mcp-events-api");
    const pending = deferred<Awaited<ReturnType<typeof loadEventsCatalog>>>();
    vi.mocked(loadEventsCatalog).mockReturnValueOnce(pending.promise);
    const server = createHttpServer();
    render(<ConformanceTab server={server} servers={[server]} onSelectServer={vi.fn()} />);
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();
    const run = screen.getByRole("button", { name: RUN_LABEL });
    expect(run).toBeDisabled();
    await act(async () => {
      if (outcome === "error") pending.reject(new Error("Discovery failed"));
      else pending.resolve({
        events: [{ name: "order", delivery: ["push"] }],
        support: { declared: true, handshakeObserved: true, listChanged: false },
      });
    });
    expect(run).toBeEnabled();
    fireEvent.click(run);
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalledOnce());
    if (outcome === "error") expect(mockRunEvents).not.toHaveBeenCalled();
    else await waitFor(() => expect(mockRunEvents).toHaveBeenCalledWith(
      server.name, expect.objectContaining({ checkIds: ["events-1", "events-2"] }),
    ));
  });

  it("lists every Events check with conformance-events-push-and-shoulds", async () => {
    enabledFlags.add("conformance-events-enabled");
    enabledFlags.add("conformance-events-push-and-shoulds");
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
    fireEvent.click(screen.getByText("Events"));
    const section = within(screen.getByTestId("conformance-events-section"));
    const { eventsRuleCatalog } =
      await import("@/test/mocks/events-rule-checks");
    expect(section.getAllByRole("checkbox", { hidden: true })).toHaveLength(
      1 + eventsRuleCatalog.length,
    );
    expect(section.getByLabelText("Run Reads a stream")).toBeInTheDocument();
    expect(
      section.getByLabelText("Run Reads a SHOULD rule"),
    ).toBeInTheDocument();
  });

  it.each([true, false])("uses the hosted Events receipt immediately (alone=%s)", async alone => {
    enabledFlags.add("conformance-events-enabled");
    mode.hosted = true;
    setupSuccessfulRunMocks();
    const server = createHttpServer();
    const view = vi.fn();
    mockRunEvents.mockResolvedValueOnce({success:true, runId:"shared", reused:false});
    render(<ConformanceTab server={server} servers={[server]} onSelectServer={vi.fn()} onViewRun={view} />);
    fireEvent.click(screen.getAllByRole("button", {name:RUN_LABEL})[0]);
    await continueSetup();
    if (alone) {
      for (const suite of ["Protocol","Apps","Tasks","OAuth"]) {
        fireEvent.click(screen.getByLabelText("Run " + suite));
      }
    }
    fireEvent.click(screen.getByText("Events"));
    fireEvent.click(screen.getByLabelText("Run Polls for an event"));
    fireEvent.click(screen.getByRole("button",{name:RUN_LABEL}));
    if (alone) {
      await waitFor(()=>expect(view).toHaveBeenCalledWith("shared"));
      expect(mockRunProtocol).not.toHaveBeenCalled();
    } else {
      await waitFor(()=>expect(mockRunProtocol).toHaveBeenCalledOnce());
      expect(view).not.toHaveBeenCalled();
      expect(await screen.findByText("Loading Events checks…")).toBeInTheDocument();
    }
    expect(mockRunEvents).toHaveBeenCalledOnce();
  });

  it.each([true, false])(
    "runs Events alone or with other suites (alone=%s)",
    async (alone) => {
      enabledFlags.add("conformance-events-enabled");
      setupSuccessfulRunMocks();
      const server = createHttpServer();
      const save = vi.fn().mockResolvedValue(undefined);
      mockRunEvents.mockResolvedValue({
        success: true,
        result: createEventsResult(),
      });
      render(
        <ConformanceTab
          server={server}
          servers={[server]}
          onSelectServer={vi.fn()}
          onSaveServerDefaults={save}
        />,
      );
      fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
      await continueSetup();
      if (alone) {
        for (const suite of ["Protocol", "Apps", "Tasks", "OAuth"]) {
          fireEvent.click(screen.getByLabelText("Run " + suite));
        }
        expect(screen.getByRole("button", { name: RUN_LABEL })).toBeDisabled();
      }
      fireEvent.click(screen.getByText("Events"));
      const section = within(screen.getByTestId("conformance-events-section"));
      const toggle = section.getByLabelText("Run Events");
      fireEvent.click(toggle);
      expect(section.getByLabelText("Run Reads every mode")).toBeChecked();
      // It still needs an off-limits event.
      expect(
        section.getByLabelText("Run Asks for what is off limits"),
      ).not.toBeChecked();
      fireEvent.click(toggle);
      fireEvent.click(section.getByLabelText("Run Polls for an event"));
      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() =>
        expect(save).toHaveBeenCalledWith(
          server.name,
          expect.anything(),
          expect.objectContaining({
            eventsInput: expect.objectContaining({ profile: "draft" }),
          }),
        ),
      );
      const again = await screen.findByRole("button", { name: "Run again" });
      await waitFor(() => expect(again).toBeEnabled());
      const row = within(suiteHeader("events"));
      expect(row.getByText("PASSED")).toBeInTheDocument();
      expect(screen.getByText("Polls for an event")).toBeInTheDocument();
      // The form stays on the setup page.
      expect(screen.queryByTestId("conformance-events-section")).toBeNull();
      expect(mockRunEvents).toHaveBeenCalledTimes(1);
      expect(mockRunProtocol).toHaveBeenCalledTimes(alone ? 0 : 1);

      fireEvent.click(again);
      await waitFor(() => expect(mockRunEvents).toHaveBeenCalledTimes(2));
      const [first, second] = mockRunEvents.mock.calls.map(
        ([, { signal: _signal, remainingRunTimeoutMs: _left,
          onCheckStart: _start, onCheckComplete: _complete, onTriggerUpdate: _update,
          ...sent }]) => sent,
      );
      expect(first).toMatchObject({
        checkIds: ["events-3"],
        protocolVersion: "2025-11-25",
        runTimeoutSeconds: 300,
      });
      expect(second).toEqual(first);
      expect(mockRunProtocol).toHaveBeenCalledTimes(alone ? 0 : 2);
    },
  );

  it("takes no points for an Events check that needs input, and says the run is incomplete", async () => {
    enabledFlags.add("conformance-events-enabled");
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
        ],
      }),
    });
    const missingInputMessage =
      "The event order needs tripId. Add it in setup, then run again.";
    mockRunEvents.mockResolvedValue({
      success: true,
      result: createEventsResult(
        {
          status: "skipped",
          skipReason: "could-not-run",
          message: "events/poll was refused.",
          details: { missingInput: "eventsEvent", missingInputMessage },
        },
        {
          outcome: "incomplete",
          passed: false,
          summary: { passed: 0, failed: 0, warned: 0, skipped: 1 },
        },
      ),
    });
    const alpha = createHttpServer({ name: "alpha" });
    window.history.replaceState(null, "", "/conformance?run=alpha");
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onLoadServerDefaults={vi.fn(async () => ({
          selection: { protocol: ["ping"], apps: [], tasks: [], oauth: false },
          inputs: {
            eventsInput: { checkInputs: { "events-3": { enabled: true } } },
          },
        }))}
      />,
    );
    expect(await screen.findByText("Needs input")).toBeVisible();
    expect(screen.getByText(missingInputMessage)).toBeInTheDocument();
    expect(
      within(suiteHeader("events")).getByText("INCOMPLETE"),
    ).toBeVisible();
    expect(
      await screen.findByText(/^Incomplete\. 1 check needs a setup change\./),
    ).toBeVisible();
    expect(screen.getAllByText("1/1").length).toBeGreaterThan(0);
  });

  describe("a run that starts from the saved picks", () => {
    const defaults = {
      runTimeoutSeconds: 12,
      selection: {
        protocol: ["ping" as const],
        apps: [],
        tasks: [],
        oauth: false,
      },
      inputs: {
        eventsInput: {
          profile: "draft" as const,
          checkInputs: {
            "events-3": {
              enabled: true,
              eventName: "order",
              arguments: { tripId: "t1" },
              trigger: { kind: "tool" as const, toolName: "create" },
              waitForEventMs: 5_000,
            },
            "events-4": { enabled: false, eventName: "order" },
          },
        },
      },
    };
    const request = {
      profile: "draft",
      checkIds: ["events-3"],
      checkInputs: {
        "events-3": {
          eventName: "order",
          arguments: { tripId: "t1" },
          trigger: { kind: "tool", toolName: "create" },
        },
      },
    };
    const open = (settings: ConformanceDefaults = defaults) => {
      const alpha = createHttpServer({ name: "alpha" });
      window.history.replaceState(null, "", "/conformance?run=alpha");
      return render(
        <ConformanceTab
          server={alpha}
          servers={[alpha]}
          onSelectServer={vi.fn()}
          onLoadServerDefaults={vi.fn(async () => settings)}
        />,
      );
    };

    it.each([undefined, "chatgpt"] as const)("discovers Push on later pages for a pinned run (profile=%s)", async (profile) => {
      enabledFlags.add("conformance-events-enabled");
      enabledFlags.add("conformance-events-push-and-shoulds");
      setupSuccessfulRunMocks();
      mockRunEvents.mockResolvedValue({ success: true, result: createEventsResult() });
      const { loadEventsCatalog } = await import("@/lib/apis/mcp-events-api");
      const support = { declared: true, beta: true, handshakeObserved: true, listChanged: false };
      vi.mocked(loadEventsCatalog)
        .mockResolvedValueOnce({ events: [], nextCursor: "next", support })
        .mockResolvedValueOnce({ events: [{ name: "order", delivery: ["push"] }], support });
      open({
        selection: defaults.selection,
        inputs: profile ? { eventsInput: { profile } } : {},
      });
      await waitFor(() => expect(mockRunEvents).toHaveBeenCalledWith(
        "alpha",
        expect.objectContaining({ profile: "beta", checkIds: ["events-1", "events-2"] }),
      ));
      expect(loadEventsCatalog).toHaveBeenLastCalledWith("alpha", "next", undefined);
    });

    it("runs the other suites if Events discovery fails on Run again", async () => {
      enabledFlags.add("conformance-events-enabled");
      enabledFlags.add("conformance-events-push-and-shoulds");
      setupSuccessfulRunMocks();
      const { loadEventsCatalog } = await import("@/lib/apis/mcp-events-api");
      vi.mocked(loadEventsCatalog).mockRejectedValueOnce(new Error("Unavailable"));
      open({ selection: defaults.selection, inputs: {} });
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalledOnce());
      expect(loadEventsCatalog).toHaveBeenCalledOnce();
      expect(mockRunEvents).not.toHaveBeenCalled();
    });

    it("respects cleared Events picks on a pinned run", async () => {
      enabledFlags.add("conformance-events-enabled");
      enabledFlags.add("conformance-events-push-and-shoulds");
      setupSuccessfulRunMocks();
      const { loadEventsCatalog } = await import("@/lib/apis/mcp-events-api");
      open({ selection: defaults.selection, inputs: { eventsInput: { checkInputs: {} } } });
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalledOnce());
      expect(loadEventsCatalog).not.toHaveBeenCalled();
      expect(mockRunEvents).not.toHaveBeenCalled();
    });

    it.each([true, false])(
      "sends the saved Events checks only when the flag is on (%s)",
      async (enabled) => {
        if (enabled) enabledFlags.add("conformance-events-enabled");
        setupSuccessfulRunMocks();
        mockRunEvents.mockResolvedValue({
          success: true,
          result: createEventsResult(),
        });
        open();
        await waitFor(() => expect(mockRunProtocol).toHaveBeenCalledTimes(1));
        if (!enabled) {
          expect(mockRunEvents).not.toHaveBeenCalled();
          return;
        }
        await waitFor(() =>
          expect(mockRunEvents).toHaveBeenCalledWith(
            "alpha",
            expect.objectContaining({
              ...request,
              runTimeoutSeconds: 12,
              protocolVersion: "2025-11-25",
            }),
          ),
        );
        expect(mockRunEvents).toHaveBeenCalledTimes(1);
      },
    );

    it("starts the hosted Events run first, and retries it as the same run", async () => {
      enabledFlags.add("conformance-events-enabled");
      mode.hosted = true;
      setupSuccessfulRunMocks();
      mockRunEvents
        .mockRejectedValueOnce(new Error("Events run did not start"))
        .mockResolvedValue({ success: true, runId: "shared", reused: false });
      open();
      const retry = await screen.findByRole("button", { name: "Retry" });
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Events run did not start",
      );
      expect(mockRunProtocol).not.toHaveBeenCalled();
      fireEvent.click(retry);
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalledTimes(1));
      expect(
        await screen.findByText("Loading Events checks…"),
      ).toBeInTheDocument();
      const [lost, kept] = mockRunEvents.mock.calls.map(([, sent]) => sent);
      expect(lost).toMatchObject({ ...request, otherSuites: ["protocol"], runTimeoutSeconds: 12 });
      expect(mockRunProtocol.mock.calls[0][1]).toMatchObject({ runTimeoutSeconds: 12 });
      expect(lost.launchId).toBeTruthy();
      expect(kept).toEqual(lost);
    });
  });
});
