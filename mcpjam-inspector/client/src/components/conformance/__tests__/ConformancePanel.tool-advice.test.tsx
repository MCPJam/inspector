import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  mockRunProtocol,
  mockListTools,
  toolOption,
  setupSuccessfulRunMocks,
  runToCompletion,
  inputBadge,
  suiteHeader,
  createHttpServer,
  resetPanelTest,
  mockToolList,
  openProtocolChecks,
} from "./conformance-panel-harness";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConformanceTab } from "../ConformanceTab";
import { RUN_LABEL } from "../ConformancePageChrome";

beforeEach(resetPanelTest);

describe("ConformanceTab", () => {
  // The page writes the active tab to `?view=`; start each test without it.
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  describe("tools the checks may call", () => {
    beforeEach(mockToolList);

    it("lists the advice under the checks, with its own log tool that stays when only it runs", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();
      // Protocol, Tasks and OAuth each list theirs; Apps has none.
      expect(
        screen.getAllByText(/^Advice: \d+ tips?, run with the checks above\.$/),
      ).toHaveLength(3);
      await user.click(
        screen.getByRole("combobox", { name: "Tool that emits logs" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      // Under the advice row: its own dropdown, filled by the check's pick,
      // and the level.
      expect(
        screen.getByRole("combobox", {
          name: "Tool that emits logs for Log Level Filtering",
        }),
      ).toHaveTextContent("echo");
      expect(
        screen.getByRole("combobox", { name: "Log level to request" }),
      ).toBeInTheDocument();

      // Only the advice runs now: the check's field goes, the advice's stays.
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Run Logs Require A Log Level" }),
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Run Logging capability declared" }),
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Run Stream Notifications Belong To The Request" }),
      );
      expect(
        screen.queryByRole("combobox", { name: "Tool that emits logs" }),
      ).toBeNull();
      expect(
        screen.getByRole("combobox", {
          name: "Tool that emits logs for Log Level Filtering",
        }),
      ).toHaveTextContent("echo");
      // Another advice left out is not asked for.
      fireEvent.click(
        screen.getByRole("checkbox", {
          name: "Run Explicit Session Termination",
        }),
      );

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
      const sent = mockRunProtocol.mock.calls[0]![1];
      expect(sent.probes).toEqual({ logLevelOverride: { toolName: "echo" } });
      expect(sent.checkIds).not.toContain("modern-logs-require-log-level");
      expect(sent.checkIds).not.toContain("logging-capability-declared");
      expect(sent.checkIds).not.toContain(
        "modern-stream-notifications-relate-to-request",
      );
      expect(sent.readinessIds).toContain("readiness-log-level-filtering");
      expect(sent.readinessIds).not.toContain("readiness-session-termination");
    });

    it("saves the advice's own log tool with the server from Settings, Not set included", async () => {
      const user = userEvent.setup();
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
      await waitFor(() => expect(screen.queryByText("Counting checks")).toBeNull());
      await user.click(
        await screen.findByRole("combobox", { name: "Tool that emits logs" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      await user.click(
        screen.getByRole("combobox", {
          name: "Tool that emits logs for Log Level Filtering",
        }),
      );
      await user.click(screen.getByRole("option", { name: "Not set" }));

      // Sent with the server's inputs, so it survives a reload and reaches
      // runs started elsewhere, instead of falling back to the shared tool.
      await waitFor(() =>
        expect(onSaveServerDefaults).toHaveBeenLastCalledWith(
          "alpha",
          expect.anything(),
          expect.objectContaining({
            logProbe: { toolName: "echo" },
            logLevelOverride: null,
          }),
        ),
      );
    });

    it("lets the advice pick its own log tool, and sends it with the run", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();
      await user.click(
        screen.getByRole("combobox", { name: "Tool that emits logs" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      expect(
        screen.getByRole("checkbox", { name: "Run Logging capability declared" }),
      ).toBeChecked();
      expect(
        screen.getByRole("checkbox", { name: "Run Logs Require A Log Level" }),
      ).toBeChecked();
      const adviceTool = screen.getByRole("combobox", {
        name: "Tool that emits logs for Log Level Filtering",
      });
      await user.click(adviceTool);
      await user.click(
        screen.getByRole("option", { name: toolOption("weather", "read-only") }),
      );
      expect(adviceTool).toHaveTextContent("weather");
      // The check keeps its own tool.
      expect(
        screen.getByRole("combobox", { name: "Tool that emits logs" }),
      ).toHaveTextContent("echo");

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
      expect(mockRunProtocol.mock.calls[0]![1].probes).toEqual({
        logProbe: { toolName: "echo" },
        loggingCapabilityProbe: { toolName: "echo" },
        streamNotificationsProbe: { toolName: "echo" },
        logLevelOverride: { toolName: "weather" },
      });
    });

    it("keeps the advice override visible when S005 is the remaining logging check", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();

      const capabilityTool = screen.getByRole("combobox", {
        name: "Tool that emits logs for Logging capability declared",
      });
      await user.click(capabilityTool);
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      const sharedTool = screen.getByRole("combobox", {
        name: "Tool that emits logs",
      });
      await user.click(sharedTool);
      await user.click(
        screen.getByRole("option", { name: toolOption("weather", "read-only") }),
      );
      const adviceTool = screen.getByRole("combobox", {
        name: "Tool that emits logs for Log Level Filtering",
      });
      await user.click(adviceTool);
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );

      await user.click(
        screen.getByRole("checkbox", { name: "Run Logs Require A Log Level" }),
      );
      expect(
        screen.getByRole("checkbox", { name: "Run Logging capability declared" }),
      ).toBeChecked();
      expect(
        screen.getByRole("combobox", {
          name: "Tool that emits logs for Log Level Filtering",
        }),
      ).toHaveTextContent("echo");

      await user.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
      expect(mockRunProtocol.mock.calls[0]![1].checkIds).not.toContain(
        "modern-logs-require-log-level",
      );
      // The logs check is left out, so its tool is not sent. The first pick
      // filled the stream notifications check.
      expect(mockRunProtocol.mock.calls[0]![1].probes).toEqual({
        loggingCapabilityProbe: { toolName: "echo" },
        streamNotificationsProbe: { toolName: "echo" },
        logLevelOverride: { toolName: "echo" },
      });
    });

    it("gives S501 its own input tool next to the shared one, and sends both", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();

      const shared = screen.getByRole("combobox", {
        name: "Tool that asks for input",
      });
      await user.click(shared);
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      // S501 had no tool, so the pick filled it.
      const own = screen.getByRole("combobox", {
        name: "Tool that asks for input for Server Asks For Input Inside Its Answer",
      });
      expect(own).toHaveTextContent("echo");
      await user.click(own);
      await user.click(
        screen.getByRole("option", { name: toolOption("weather", "read-only") }),
      );
      // The other input checks keep their tool.
      expect(shared).toHaveTextContent("echo");

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
      expect(mockRunProtocol.mock.calls[0]![1].probes).toMatchObject({
        inputRequiredProbe: { toolName: "echo" },
        serverRequestsProbe: { toolName: "weather" },
      });
    });

    it("marks S501 by its own tool, not the shared one", async () => {
      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "echo",
            annotations: { readOnlyHint: true },
            inputSchema: {
              type: "object",
              properties: { projectId: { type: "string" } },
              required: ["projectId"],
            },
          },
          { name: "weather", annotations: { readOnlyHint: true } },
        ],
      });
      const user = userEvent.setup();
      await openProtocolChecks();

      // The shared tool still needs its required argument.
      await user.click(
        screen.getByRole("combobox", { name: "Tool that asks for input" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      const row = screen.getByRole("button", {
        name: /^Server Asks For Input Inside Its Answer/,
      });
      expect(row).toHaveTextContent("Needs input");

      await user.click(
        screen.getByRole("combobox", {
          name: "Tool that asks for input for Server Asks For Input Inside Its Answer",
        }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("weather", "read-only") }),
      );
      expect(row).toHaveTextContent("Input set");
    });

    it("marks S501 by its own tool when only that tool needs an argument", async () => {
      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "echo",
            annotations: { readOnlyHint: true },
            inputSchema: {
              type: "object",
              properties: { projectId: { type: "string" } },
              required: ["projectId"],
            },
          },
          { name: "weather", annotations: { readOnlyHint: true } },
        ],
      });
      const user = userEvent.setup();
      await openProtocolChecks();

      await user.click(
        screen.getByRole("combobox", { name: "Tool that asks for input" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("weather", "read-only") }),
      );
      const row = screen.getByRole("button", {
        name: /^Server Asks For Input Inside Its Answer/,
      });
      expect(row).toHaveTextContent("Input set");

      // S501's own tool still needs its required argument.
      await user.click(
        screen.getByRole("combobox", {
          name: "Tool that asks for input for Server Asks For Input Inside Its Answer",
        }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      expect(row).toHaveTextContent("Needs input");
    });

    it("marks S500 by its own tool, not the shared one", async () => {
      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "echo",
            annotations: { readOnlyHint: true },
            inputSchema: {
              type: "object",
              properties: { projectId: { type: "string" } },
              required: ["projectId"],
            },
          },
          { name: "weather", annotations: { readOnlyHint: true } },
        ],
      });
      const user = userEvent.setup();
      await openProtocolChecks();

      // The shared tool still needs its required argument.
      await user.click(
        screen.getByRole("combobox", { name: "Tool that asks for input" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      const row = screen.getByRole("button", {
        name: /^Input Request Keys Are Unique/,
      });
      expect(row).toHaveTextContent("Needs input");

      await user.click(
        screen.getByRole("combobox", {
          name: "Tool that asks for input for Input Request Keys Are Unique",
        }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("weather", "read-only") }),
      );
      expect(row).toHaveTextContent("Input set");
    });

    it("marks S500 by its own tool when only that tool needs an argument", async () => {
      mockListTools.mockResolvedValue({
        tools: [
          {
            name: "echo",
            annotations: { readOnlyHint: true },
            inputSchema: {
              type: "object",
              properties: { projectId: { type: "string" } },
              required: ["projectId"],
            },
          },
          { name: "weather", annotations: { readOnlyHint: true } },
        ],
      });
      const user = userEvent.setup();
      await openProtocolChecks();

      await user.click(
        screen.getByRole("combobox", { name: "Tool that asks for input" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("weather", "read-only") }),
      );
      const row = screen.getByRole("button", {
        name: /^Input Request Keys Are Unique/,
      });
      expect(row).toHaveTextContent("Input set");

      // S500's own tool still needs its required argument.
      await user.click(
        screen.getByRole("combobox", {
          name: "Tool that asks for input for Input Request Keys Are Unique",
        }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      expect(row).toHaveTextContent("Needs input");
    });

    it("gives S500 its own input tool next to the shared one, and sends both", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();

      const shared = screen.getByRole("combobox", {
        name: "Tool that asks for input",
      });
      await user.click(shared);
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      // S500 had no tool, so the pick filled it.
      const own = screen.getByRole("combobox", {
        name: "Tool that asks for input for Input Request Keys Are Unique",
      });
      expect(own).toHaveTextContent("echo");
      await user.click(own);
      await user.click(
        screen.getByRole("option", { name: toolOption("weather", "read-only") }),
      );
      // The shared tool and S501's own field stay as they were.
      expect(shared).toHaveTextContent("echo");
      const s501 = screen.getByRole("combobox", {
        name: "Tool that asks for input for Server Asks For Input Inside Its Answer",
      });
      expect(s501).toHaveTextContent("echo");

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
      const sent = mockRunProtocol.mock.calls[0]![1].probes;
      expect(sent).toMatchObject({
        inputRequiredProbe: { toolName: "echo" },
        inputRequestKeysProbe: { toolName: "weather" },
        serverRequestsProbe: { toolName: "echo" },
      });
    });

    it("drops and brings back the advice with the suite's box", async () => {
      const user = userEvent.setup();
      await openProtocolChecks();
      // The advice calls the logs tool, so it can run once that is set.
      await user.click(
        screen.getByRole("combobox", { name: "Tool that emits logs" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      const suite = screen.getByRole("checkbox", { name: "Run Protocol" });
      const advice = screen.getByRole("checkbox", {
        name: "Run Log Level Filtering",
      });
      expect(advice).toHaveAttribute("data-state", "checked");

      // Twelve protocol checks still need a tool, so the box shows a dash. A
      // click leaves the suite out, advice included; the next picks it all
      // back and shakes the needs-input tag.
      expect(suite).toHaveAttribute("data-state", "indeterminate");
      fireEvent.click(suite);
      expect(suite).toHaveAttribute("data-state", "unchecked");
      expect(advice).toHaveAttribute("data-state", "unchecked");
      fireEvent.click(suite);
      expect(suite).toHaveAttribute("data-state", "indeterminate");
      expect(advice).toHaveAttribute("data-state", "checked");
      expect(advice).toBeEnabled();
      expect(
        within(suiteHeader("protocol")).getByText(
          inputBadge("19 optional checks need input"),
        ),
      ).toHaveClass("animate-needs-input-shake");
    });
  });
});
