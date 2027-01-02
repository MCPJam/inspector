import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mockRunProtocol,
  mockListTools,
  toolOption,
  setupSuccessfulRunMocks,
  inputBadge,
  suiteHeader,
  resetPanelTest,
  mockToolList,
  toStep2,
  NAME_HEADER_TOOL,
  NAME_HEADER_CHECK,
  fieldOf,
  openProtocolChecks,
} from "./conformance-panel-harness";
import { screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RUN_LABEL } from "../ConformancePageChrome";

beforeEach(resetPanelTest);

describe("ConformanceTab", () => {
  // The page writes the active tab to `?view=`; start each test without it.
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  describe("tools the checks may call", () => {
    beforeEach(mockToolList);

    it.each([
      {
        suite: "Protocol",
        field: "Tool that emits logs",
        row: "Logs Require A Log Level",
        missing: "20 optional checks need input",
        // The logging checks the pick filled have the tool, not its arguments.
        ready: "19 optional checks need input",
      },
      {
        suite: "Tasks",
        field: "Tool that creates a task",
        row: "Result Type Discipline",
        missing: "19 optional checks need input",
        ready: undefined,
      },
    ])(
      "keeps required-argument badges in $suite until arguments are valid",
      async ({ suite, field, row, missing, ready }) => {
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
          ],
        });
        const user = userEvent.setup();
        await toStep2();
        const header = screen.getByRole("button", {
          name: new RegExp(`^${suite}.*checks selected$`),
        });
        fireEvent.click(header);
        const tool = screen.getByRole("combobox", { name: field });
        await waitFor(() => expect(tool).toBeEnabled());
        await user.click(tool);
        await user.click(
          screen.getByRole("option", { name: toolOption("echo", "read-only") }),
        );
        const checkRow = screen.getByRole("button", {
          name: new RegExp(`^${row}`),
        });
        expect(checkRow).toHaveTextContent("Needs input");
        expect(
          within(header).getByText(inputBadge(missing)),
        ).toBeInTheDocument();

        // Filled in through the form built from the tool's input schema.
        const args = fieldOf(tool).getByPlaceholderText("Enter projectId");
        fireEvent.change(args, { target: { value: "project-1" } });
        expect(checkRow).toHaveTextContent("Input set");
        if (ready)
          expect(
            within(header).getByText(inputBadge(ready)),
          ).toBeInTheDocument();
        else expect(within(header).queryByText(/needs? input/)).toBeNull();

        // An emptied required box is not sent, so the check needs input again.
        fireEvent.change(args, { target: { value: "" } });
        expect(checkRow).toHaveTextContent("Needs input");
        fireEvent.click(header);
        expect(header).toHaveAttribute("aria-expanded", "false");
        expect(
          within(header).getByText(inputBadge(missing)),
        ).toBeInTheDocument();
      },
    );

    it.each([
      {
        suite: "Protocol",
        field: "Tool that emits logs",
        row: "Logs Require A Log Level",
      },
      {
        suite: "Tasks",
        field: "Tool that creates a task",
        row: "Result Type Discipline",
      },
    ])(
      "clears $suite badges after manual selection when the schema cannot be checked",
      async ({ suite, field, row }) => {
        mockListTools.mockResolvedValue({
          tools: [
            {
              name: "echo",
              annotations: { readOnlyHint: true },
              inputSchema: {
                type: "object",
                properties: {
                  d: { type: "string", pattern: "^\\d{4}\\-\\d{2}$" },
                },
              },
            },
          ],
        });
        const user = userEvent.setup();
        await toStep2();
        const header = screen.getByRole("button", {
          name: new RegExp(`^${suite}.*checks selected$`),
        });
        fireEvent.click(header);
        const tool = screen.getByRole("combobox", { name: field });
        await waitFor(() => expect(tool).toBeEnabled());
        const checkRow = screen.getByRole("button", {
          name: new RegExp(`^${row}`),
        });
        expect(checkRow).toHaveTextContent("Needs input");
        await user.click(tool);
        await user.click(
          screen.getByRole("option", { name: toolOption("echo", "read-only") }),
        );
        expect(checkRow).toHaveTextContent("Input set");
        // An optional argument: untick skip, then fill it in.
        fireEvent.click(fieldOf(tool).getByRole("checkbox", { name: "skip" }));
        fireEvent.change(fieldOf(tool).getByPlaceholderText("Enter d"), {
          target: { value: "2026-11" },
        });
        expect(checkRow).toHaveTextContent("Input set");
        fireEvent.click(header);
        if (suite === "Tasks")
          expect(within(header).queryByText(/needs? input/)).toBeNull();
        else
          expect(
            within(header).getByText(
              inputBadge("17 optional checks need input"),
            ),
          ).toBeInTheDocument();
      },
    );

    it("sends the output check's tool on its own", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();

      await user.click(
        screen.getByRole("combobox", { name: "Tool to check output" }),
      );
      // Only tools that declare an output schema can be graded.
      expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(
        ["Not set", "weather·read-only"],
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("weather", "read-only") }),
      );

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() =>
        expect(mockRunProtocol).toHaveBeenCalledWith(
          "alpha",
          expect.objectContaining({
            // The pick fills the checks that had no tool yet.
            probes: {
              toolCallProbe: { toolName: "weather" },
              missingNameHeaderErrorCodeProbe: { toolName: "weather" },
              missingNameHeaderStatusProbe: { toolName: "weather" },
              paramHeaderMismatchRejectedProbe: { toolName: "weather" },
            },
          }),
        ),
      );
    });

    it("sends the progress check's own tool, picked from every tool", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();

      const progress = screen.getByRole("combobox", {
        name: "Tool that reports progress",
      });
      await user.click(progress);
      // Any tool may report progress: the list is not limited to tools with
      // an output schema, as the output check's is.
      expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
        "Not set",
        "echo·read-only",
        "weather·read-only",
        "delete_row·may modify data",
      ]);
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() =>
        expect(mockRunProtocol).toHaveBeenCalledWith(
          "alpha",
          expect.objectContaining({
            // The pick fills the progress checks that had no tool yet.
            probes: {
              progressProbe: { toolName: "echo" },
              progressTokenFromActiveRequestProbe: { toolName: "echo" },
              progressOnlyWhileInProgressProbe: { toolName: "echo" },
            },
          }),
        ),
      );
    });

    it("sends the progress tool even with the output check left out", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();

      await user.click(
        screen.getByRole("combobox", { name: "Tool to check output" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("weather", "read-only") }),
      );
      await user.click(
        screen.getByRole("combobox", { name: "Tool that reports progress" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Run Tool Output Schema Honored" }),
      );

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
      // The header checks call their own copy of the output tool, so the
      // output tool itself is not sent.
      expect(mockRunProtocol.mock.calls[0]![1].probes).toEqual({
        missingNameHeaderErrorCodeProbe: { toolName: "weather" },
        missingNameHeaderStatusProbe: { toolName: "weather" },
        paramHeaderMismatchRejectedProbe: { toolName: "weather" },
        progressProbe: { toolName: "echo" },
        progressTokenFromActiveRequestProbe: { toolName: "echo" },
        progressOnlyWhileInProgressProbe: { toolName: "echo" },
      });
    });

    it("lets the missing Mcp-Name check pick its own tool, and sends it with the run", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();

      const own = screen.getByRole("combobox", {
        name: "Tool to call without the Mcp-Name header for Missing Mcp-Name Header Error Code",
      });
      expect(own).toHaveTextContent("Not set");
      await user.click(own);
      // Any tool can be called without the header, with or without an
      // output schema.
      expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(
        [
          "Not set",
          "echo·read-only",
          "weather·read-only",
          "delete_row·may modify data",
        ],
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      expect(own).toHaveTextContent("echo");
      // echo declares no output schema, so the output check is not filled.
      expect(
        screen.getByRole("combobox", { name: "Tool to check output" }),
      ).not.toHaveTextContent("echo");

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
      // The other header checks had no tool, so the pick filled them.
      expect(mockRunProtocol.mock.calls[0]![1].probes).toEqual({
        missingNameHeaderErrorCodeProbe: { toolName: "echo" },
        missingNameHeaderStatusProbe: { toolName: "echo" },
        paramHeaderMismatchRejectedProbe: { toolName: "echo" },
      });
    });

    it("asks under the check which tool to call, and runs with it", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();

      // One field per tool, under the check that calls it.
      expect(
        screen.getByRole("combobox", { name: "Tool that asks for input" }),
      ).toBeInTheDocument();
      // Two checks call it, each again on every retry: not "once".
      expect(
        screen.getAllByText(/^Called once by each check that uses it/),
      ).not.toHaveLength(0);
      // The log level shows only once a tool is picked.
      expect(
        screen.queryByRole("combobox", { name: "Log level to request" }),
      ).toBeNull();

      const logs = screen.getByRole("combobox", {
        name: "Tool that emits logs",
      });
      await user.click(logs);
      // Read-only tools first, and a warning on one that may modify data.
      const options = screen.getAllByRole("option").map((o) => o.textContent);
      expect(options).toEqual([
        "Not set",
        "echo·read-only",
        "weather·read-only",
        "delete_row·may modify data",
      ]);
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );

      // A form from the tool's input schema; message is optional, so it
      // starts skipped.
      fireEvent.click(fieldOf(logs).getByRole("checkbox", { name: "skip" }));
      fireEvent.change(fieldOf(logs).getByPlaceholderText("Enter message"), {
        target: { value: "hi" },
      });
      expect(screen.getByRole("button", { name: RUN_LABEL })).toBeEnabled();

      // The level the log level advice asks for: the SDK's default until
      // picked.
      const level = screen.getByRole("combobox", {
        name: "Log level to request",
      });
      expect(level).toHaveTextContent("warning");
      await user.click(level);
      await user.click(screen.getByRole("option", { name: "info" }));

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      // The pick filled the other logging checks; the level is the advice's.
      const sent = {
        probes: {
          logProbe: { toolName: "echo", arguments: { message: "hi" } },
          loggingCapabilityProbe: { toolName: "echo" },
          streamNotificationsProbe: { toolName: "echo" },
          logLevelOverride: { toolName: "echo", level: "info" },
        },
      };
      await waitFor(() =>
        expect(mockRunProtocol).toHaveBeenCalledWith(
          "alpha",
          expect.objectContaining(sent),
        ),
      );

      // Kept for the server: Run again calls the same tool.
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
      );
      mockRunProtocol.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Run again" }));
      await waitFor(() =>
        expect(mockRunProtocol).toHaveBeenCalledWith(
          "alpha",
          expect.objectContaining(sent),
        ),
      );
    });

    it("lets the logging capability check use its own tool", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();

      const capabilityTool = screen.getByRole("combobox", {
        name: "Tool that emits logs for Logging capability declared",
      });
      expect(
        screen.getAllByRole("combobox", {
          name: "Tool that emits logs for Logging capability declared",
        }),
      ).toHaveLength(1);
      expect(
        screen.getByRole("combobox", { name: "Tool that emits logs" }),
      ).toBeInTheDocument();
      await user.click(capabilityTool);
      await user.click(
        screen.getByRole("option", { name: toolOption("weather", "read-only") }),
      );

      const sharedTool = screen.getByRole("combobox", {
        name: "Tool that emits logs",
      });
      await user.click(sharedTool);
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() =>
        expect(mockRunProtocol).toHaveBeenCalledWith(
          "alpha",
          expect.objectContaining({
            // The first pick filled every logging check; the second changed
            // only the shared one.
            probes: {
              logProbe: { toolName: "echo" },
              loggingCapabilityProbe: { toolName: "weather" },
              streamNotificationsProbe: { toolName: "weather" },
              logLevelOverride: { toolName: "weather" },
            },
          }),
        ),
      );
    });

    it("marks only the check left Not set as needing input, and sends Not set with the run", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();

      const sharedTool = screen.getByRole("combobox", {
        name: "Tool that emits logs",
      });
      await user.click(sharedTool);
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      const capabilityTool = screen.getByRole("combobox", {
        name: "Tool that emits logs for Logging capability declared",
      });
      await user.click(capabilityTool);
      await user.click(screen.getByRole("option", { name: "Not set" }));

      const capability = screen.getByRole("checkbox", {
        name: "Run Logging capability declared",
      });
      expect(capability).toHaveAttribute("data-state", "unchecked");
      expect(capability).toBeDisabled();
      expect(
        screen.getByRole("checkbox", { name: "Run Logs Require A Log Level" }),
      ).toHaveAttribute("data-state", "checked");
      expect(screen.getByRole("button", { name: RUN_LABEL })).toBeEnabled();

      await user.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
      // It does not fall back to the shared tool: it is reported as not run.
      expect(mockRunProtocol.mock.calls[0]![1].probes).toMatchObject({
        logProbe: { toolName: "echo" },
        loggingCapabilityProbe: null,
      });
    });

    it("lists the tool's own arguments as fields", async () => {
      const user = userEvent.setup();
      await openProtocolChecks();
      const logs = screen.getByRole("combobox", {
        name: "Tool that emits logs",
      });
      await user.click(logs);
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );

      expect(fieldOf(logs).getByText("message")).toBeInTheDocument();
      expect(
        fieldOf(logs).getByPlaceholderText("Enter message"),
      ).toBeInTheDocument();
      expect(fieldOf(logs).queryByRole("switch")).toBeNull();
    });

    it("flags the checks that need an input before the suite is opened", async () => {
      const user = userEvent.setup();
      await toStep2();

      // Closed: the header says how many picked checks still need one.
      const header = screen.getByRole("button", {
        name: /^Protocol.*checks selected$/,
      });
      expect(header).toHaveAttribute("aria-expanded", "false");
      expect(
        within(header).getByText(inputBadge("22 optional checks need input")),
      ).toBeInTheDocument();
      // The protocol suite runs without these tools, so the badge says so.
      expect(within(header).getByText("optional").tagName).toBe("EM");

      fireEvent.click(header);
      // Fifteen protocol checks, seven prompt checks, the log advice,
      // nineteen Tasks checks, the Apps check that calls a UI tool, and the
      // OAuth insufficient scope check.
      expect(screen.getAllByText("Needs input")).toHaveLength(44);
      const absentHeader = screen.getByRole("checkbox", {
        name: "Run No Mcp-Param Header for Absent Arguments",
      });
      expect(absentHeader).toBeDisabled();
      await user.click(screen.getByRole("combobox", { name: /Tool with an optional header argument/ }));
      expect(screen.getByRole("option", { name: toolOption("echo", "read-only") })).toBeInTheDocument();
      expect(screen.queryByRole("option", { name: toolOption("weather", "read-only") })).toBeNull();
      await user.keyboard("{Escape}");
      await waitFor(() =>
        expect(
          screen.getByRole("combobox", { name: "Tool that emits logs" }),
        ).toBeEnabled(),
      );
      await user.click(
        screen.getByRole("combobox", { name: "Tool that emits logs" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );

      expect(screen.getAllByText("Input set")).toHaveLength(4);
      expect(screen.getAllByText("Needs input")).toHaveLength(40);
      expect(absentHeader).toBeDisabled();
      expect(
        within(header).getByText(inputBadge("19 optional checks need input")),
      ).toBeInTheDocument();
    });

    it("flags the OAuth scope check until it has a tool and a scope", async () => {
      const user = userEvent.setup();
      await toStep2();

      const header = suiteHeader("oauth");
      expect(
        within(header).getByText(inputBadge("1 optional check needs input")),
      ).toBeInTheDocument();
      fireEvent.click(header);
      const box = screen.getByRole("checkbox", {
        name: "Run Insufficient Scope Returns 403",
      });
      expect(box).not.toBeChecked();
      expect(box).toBeDisabled();

      fireEvent.change(screen.getByLabelText("Scope to leave out"), {
        target: { value: "orders:write" },
      });
      // A scope alone is not enough: the check still needs its tool.
      expect(box).toBeDisabled();
      const tool = screen.getByRole("combobox", {
        name: /^Tool that needs the scope/,
      });
      await waitFor(() => expect(tool).toBeEnabled());
      await user.click(tool);
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );

      await waitFor(() => expect(box).toBeChecked());
      expect(box).toBeEnabled();
      expect(
        within(header).queryByText(inputBadge("1 optional check needs input")),
      ).toBeNull();
    });

    it("shows checks that need input unchecked until they have it", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await toStep2();

      // Fifteen protocol checks still need a tool: the count leaves them out,
      // so the suite's box shows a dash.
      const header = screen.getByRole("button", {
        name: /^Protocol.*checks selected$/,
      });
      const [, picked, total] = header
        .textContent!.match(/(\d+)\/(\d+) checks selected/)!
        .map(Number);
      expect(picked).toBe(total! - 22);
      const suiteBox = screen.getByRole("checkbox", { name: "Run Protocol" });
      expect(suiteBox).toHaveAttribute("data-state", "indeterminate");

      fireEvent.click(header);
      const loggingCapabilityCheck = screen.getByRole("checkbox", {
        name: "Run Logging capability declared",
      });
      expect(loggingCapabilityCheck).toHaveAttribute("data-state", "unchecked");
      expect(loggingCapabilityCheck).toBeDisabled();
      const logsCheck = screen.getByRole("checkbox", {
        name: "Run Logs Require A Log Level",
      });
      expect(logsCheck).toHaveAttribute("data-state", "unchecked");
      expect(logsCheck).toBeDisabled();

      // The box toggles: the dash leaves the suite out, and selecting all
      // again shakes the needs-input tag as it comes back.
      const badge = inputBadge("22 optional checks need input");
      expect(within(header).getByText(badge)).not.toHaveClass(
        "animate-needs-input-shake",
      );
      fireEvent.click(suiteBox);
      expect(header).toHaveTextContent(`0/${total} checks selected`);
      expect(suiteBox).toHaveAttribute("data-state", "unchecked");
      expect(within(header).queryByText(/needs? input/)).toBeNull();
      fireEvent.click(suiteBox);
      expect(header).toHaveTextContent(
        `${total! - 22}/${total} checks selected`,
      );
      expect(suiteBox).toHaveAttribute("data-state", "indeterminate");
      expect(within(header).getByText(badge)).toHaveClass(
        "animate-needs-input-shake",
      );

      // The tool field stays under the locked check, so it can still be set.
      const logs = screen.getByRole("combobox", {
        name: "Tool that emits logs",
      });
      await waitFor(() => expect(logs).toBeEnabled());
      await user.click(logs);
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      expect(loggingCapabilityCheck).toHaveAttribute("data-state", "checked");
      expect(loggingCapabilityCheck).toBeEnabled();
      expect(logsCheck).toHaveAttribute("data-state", "checked");
      expect(logsCheck).toBeEnabled();
      expect(header).toHaveTextContent(
        `${total! - 19}/${total} checks selected`,
      );
      expect(suiteBox).toHaveAttribute("data-state", "indeterminate");

      // The run still sends the checks without a tool, so the result reports
      // them as not run for want of input, like Run again does.
      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
      const { checkIds } = mockRunProtocol.mock.calls[0]![1] as {
        checkIds?: string[];
      };
      expect(checkIds).toBeUndefined();
    });

    it("accepts a modern tool name when the connected catalog uses a legacy version", async () => {
      mockListTools.mockResolvedValue({ tools: [{ name: "legacy_tool" }] });
      await toStep2("2026-07-28", "2025-11-25");
      fireEvent.click(screen.getByRole("button", { name: /^Protocol.*checks selected$/ }));
      const input = screen.getByLabelText("Tool with an optional header argument");
      fireEvent.change(input, { target: { value: "modern_tool" } });
      expect(input).toHaveValue("modern_tool");
      expect(screen.getByRole("checkbox", { name: "Run No Mcp-Param Header for Absent Arguments" })).toBeEnabled();
    });

    it("shades the output check when no tool declares an output schema", async () => {
      const user = userEvent.setup();
      mockListTools.mockResolvedValue({
        tools: [{ name: "echo", annotations: { readOnlyHint: true } }],
      });
      await toStep2();
      const header = screen.getByRole("button", {
        name: /^Protocol.*checks selected$/,
      });
      fireEvent.click(header);
      await waitFor(() =>
        expect(
          screen.getByRole("combobox", { name: "Tool that emits logs" }),
        ).toBeEnabled(),
      );

      // Nothing to grade, so the check does not apply: no field, no tag, no
      // count. It stays picked, so it runs once a tool declares a schema.
      expect(
        screen.queryByRole("combobox", { name: "Tool to check output" }),
      ).toBeNull();
      const box = screen.getByRole("checkbox", {
        name: "Run Tool Output Schema Honored",
      });
      expect(box).toBeChecked();
      const absentHeader = screen.getByRole("checkbox", { name: "Run No Mcp-Param Header for Absent Arguments" });
      expect(absentHeader).toBeChecked();
      expect(absentHeader.closest("label")!.parentElement).toHaveClass("opacity-50");
      const row = box.closest("label")!.parentElement!;
      expect(row).toHaveClass("opacity-50");
      await user.hover(within(row).getByText("Tool Output Schema Honored"));
      expect(await screen.findByRole("tooltip")).toHaveTextContent(
        "No tool on this server declares an output schema, so this check does not apply.",
      );
      // S129 calls any tool, so it still asks for one.
      expect(
        screen.getByRole("combobox", {
          name: `${NAME_HEADER_TOOL} for ${NAME_HEADER_CHECK}`,
        }),
      ).toBeInTheDocument();
      expect(
        within(header).getByText(inputBadge("20 optional checks need input")),
      ).toBeInTheDocument();
    });
  });
});
