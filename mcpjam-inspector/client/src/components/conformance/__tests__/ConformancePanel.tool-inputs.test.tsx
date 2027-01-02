import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  enabledFlags,
  mockRunProtocol,
  mockRunTasks,
  mockListTools,
  toolOption,
  setupSuccessfulRunMocks,
  inputBadge,
  resetPanelTest,
  mockToolList,
  toStep2,
  NAME_HEADER_TOOL,
  NAME_HEADER_CHECK,
  openProtocolChecks,
} from "./conformance-panel-harness";
import { screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TASKS_CHECK_CATALOG } from "@mcpjam/sdk/browser";
import { RUN_LABEL } from "../ConformancePageChrome";

beforeEach(resetPanelTest);

describe("ConformanceTab", () => {
  // The page writes the active tab to `?view=`; start each test without it.
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  describe("tools the checks may call", () => {
    beforeEach(mockToolList);

    it("gives the missing Mcp-Name header check its own tool, filled from the output check's", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();

      const ownTool = screen.getByRole("combobox", {
        name: `${NAME_HEADER_TOOL} for ${NAME_HEADER_CHECK}`,
      });
      const outputTool = screen.getByRole("combobox", {
        name: "Tool to check output",
      });
      await user.click(outputTool);
      await user.click(
        screen.getByRole("option", { name: toolOption("weather", "read-only") }),
      );
      // It had no tool, so the pick filled it.
      expect(ownTool).toHaveTextContent("weather");

      // The call is refused, not graded, so every tool is offered.
      await user.click(ownTool);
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
      expect(ownTool).toHaveTextContent("echo");
      expect(outputTool).toHaveTextContent("weather");

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
      expect(mockRunProtocol.mock.calls[0]![1].probes).toEqual({
        toolCallProbe: { toolName: "weather" },
        missingNameHeaderErrorCodeProbe: { toolName: "weather" },
        missingNameHeaderStatusProbe: { toolName: "echo" },
        paramHeaderMismatchRejectedProbe: { toolName: "weather" },
      });
    });

    it("sends only the missing Mcp-Name header check's own tool when the output check is left out", async () => {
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
        screen.getByRole("combobox", {
          name: `${NAME_HEADER_TOOL} for ${NAME_HEADER_CHECK}`,
        }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Run Tool Output Schema Honored" }),
      );
      // S128 and S124 also call the output check's tool, so they are left
      // out too.
      fireEvent.click(
        screen.getByRole("checkbox", {
          name: "Run Missing Mcp-Name Header Error Code",
        }),
      );
      fireEvent.click(
        screen.getByRole("checkbox", {
          name: "Run Mismatched Mcp-Param Header Refused",
        }),
      );

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
      const sent = mockRunProtocol.mock.calls[0]![1];
      expect(sent.probes).toEqual({
        missingNameHeaderStatusProbe: { toolName: "echo" },
      });
      expect(sent.checkIds).toContain("modern-missing-name-header-status");
      expect(sent.checkIds).not.toContain(
        "modern-tool-output-schema-conformant",
      );
      expect(sent.checkIds).not.toContain(
        "modern-missing-name-header-error-code",
      );
    });

    it("asks for logging, output and progress tools on Auto, where modern checks do not run", async () => {
      await toStep2("auto");
      const header = screen.getByRole("button", {
        name: /^Protocol.*checks selected$/,
      });
      // Auto negotiates a 2025 revision. S005, the output schema rule and the progress checks run
      // there and each needs its tool.
      expect(
        within(header).getByText(inputBadge("12 optional checks need input")),
      ).toBeInTheDocument();
      fireEvent.click(header);
      // Tasks needs its tool on Auto as before (nineteen checks), and the
      // Apps check its UI tool, and the OAuth insufficient scope check; the
      // logging and output checks and the progress checks add five more, and
      // the prompt checks seven.
      expect(screen.getAllByText("Needs input")).toHaveLength(33);
      expect(
        screen.getByRole("combobox", {
          name: "Tool that emits logs for Logging capability declared",
        }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("combobox", { name: "Tool that emits logs" }),
      ).toBeNull();
      expect(
        screen.getByRole("combobox", { name: "Tool to check output" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("combobox", { name: "Tool that reports progress" }),
      ).toBeInTheDocument();
      // The tools only 2026-07-28 checks call are still not asked for.
      expect(
        screen.queryByRole("combobox", { name: "Tool that asks for input" }),
      ).toBeNull();
    });

    it("gives the mismatched Mcp-Param header check its own tool, filled from the output check's", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();

      const ownTool = screen.getByRole("combobox", {
        name: "Tool with a header argument for Mismatched Mcp-Param Header Refused",
      });
      const outputTool = screen.getByRole("combobox", {
        name: "Tool to check output",
      });
      await user.click(outputTool);
      await user.click(
        screen.getByRole("option", { name: toolOption("weather", "read-only") }),
      );
      // It had no tool, so the pick filled it.
      expect(ownTool).toHaveTextContent("weather");

      await user.click(ownTool);
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      expect(ownTool).toHaveTextContent("echo");
      expect(outputTool).toHaveTextContent("weather");

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
      expect(mockRunProtocol.mock.calls[0]![1].probes).toMatchObject({
        toolCallProbe: { toolName: "weather" },
        paramHeaderMismatchRejectedProbe: { toolName: "echo" },
      });
    });

    it("judges the stream notifications check by its own tool, not the shared one", async () => {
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
          {
            name: "plain",
            annotations: { readOnlyHint: true },
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });
      const user = userEvent.setup();
      await openProtocolChecks();
      // The shared tool still lacks its required argument.
      await user.click(
        screen.getByRole("combobox", { name: "Tool that emits logs" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      const row = screen.getByRole("button", {
        name: /^Stream Notifications Belong To The Request/,
      });
      expect(row).toHaveTextContent("Needs input");

      await user.click(
        screen.getByRole("combobox", {
          name: "Tool that emits logs for Stream Notifications Belong To The Request",
        }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("plain", "read-only") }),
      );
      expect(row).toHaveTextContent("Input set");
    });

    it.each(["auto", "2025-03-26"])(
      "uses one S005 picker and routes it alone on %s",
      async (pin) => {
        const user = userEvent.setup();
        setupSuccessfulRunMocks();
        await toStep2(pin);
        const header = screen.getByRole("button", {
          name: /^Protocol.*checks selected$/,
        });
        if (pin === "2025-03-26") {
          expect(
            within(header).getByText(inputBadge("11 optional checks need input")),
          ).toBeInTheDocument();
        }
        fireEvent.click(header);
        if (pin === "2025-03-26") {
          expect(
            screen.queryByRole("combobox", { name: "Tool to check output" }),
          ).toBeNull();
          expect(
            screen.queryByRole("checkbox", {
              name: "Run Tool Output Schema Honored",
            }),
          ).toBeNull();
        }
        const capabilityTool = screen.getByRole("combobox", {
          name: "Tool that emits logs for Logging capability declared",
        });
        expect(
          screen.getAllByRole("combobox", {
            name: "Tool that emits logs for Logging capability declared",
          }),
        ).toHaveLength(1);
        expect(
          screen.queryByRole("combobox", { name: "Tool that emits logs" }),
        ).toBeNull();
        await user.click(capabilityTool);
        await user.click(
          screen.getByRole("option", {
            name: toolOption("echo", "read-only"),
          }),
        );
        fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
        await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
        const sent = mockRunProtocol.mock.calls[0]![1];
        expect(sent.probes).toEqual({
          loggingCapabilityProbe: { toolName: "echo" },
        });
      },
    );

    it.each(["2025-06-18", "2025-11-25"])(
      "asks for the output tool on %s, where the rule exists too",
      async (pin) => {
        await toStep2(pin);
        const header = screen.getByRole("button", {
          name: /^Protocol.*checks selected$/,
        });
        fireEvent.click(header);
        // Picked, and waiting on its tool: the app shows such a row unchecked
        // and locked until a tool is set, as it does on 2026-07-28.
        expect(
          screen.getByRole("checkbox", { name: "Run Tool Output Schema Honored" }),
        ).toBeDisabled();
        expect(
          within(header).getByText(inputBadge("12 optional checks need input")),
        ).toBeInTheDocument();
        expect(
          screen.getByRole("combobox", { name: "Tool to check output" }),
        ).toBeInTheDocument();
        expect(
          screen.getByRole("combobox", {
            name: "Tool that emits logs for Logging capability declared",
          }),
        ).toBeInTheDocument();
      },
    );

    it.each([
      ["auto", undefined],
      ["2025-11-25", undefined],
      ["2026-07-28", undefined],
      ["2026-07-28", "required"],
      ["2026-07-28", "optional"],
    ])(
      "flags missing Tasks inputs on %s with task support %s even when the suite is closed",
      async (pin, taskSupport) => {
        if (taskSupport) {
          mockListTools.mockResolvedValue({
            tools: [
              {
                name: "echo",
                annotations: { readOnlyHint: true },
                execution: { taskSupport },
              },
            ],
          });
        }
        const user = userEvent.setup();
        await toStep2(pin);
        const header = screen.getByRole("button", {
          name: /^Tasks.*checks selected$/,
        });
        expect(header).toHaveAttribute("aria-expanded", "false");
        expect(
          within(header).getByText(inputBadge("19 optional checks need input")),
        ).toBeInTheDocument();
        expect(within(header).getByText("optional").tagName).toBe("EM");

        const suite = screen.getByRole("checkbox", { name: "Run Tasks" });
        // Every check is picked and the rest wait on input: the box shows a
        // dash, a click leaves the suite out, and the next picks every check
        // again with the tag shaking.
        expect(suite).toHaveAttribute("data-state", "indeterminate");
        fireEvent.click(suite);
        expect(suite).toHaveAttribute("data-state", "unchecked");
        expect(within(header).queryByText(/needs? input/)).toBeNull();
        fireEvent.click(suite);
        expect(suite).toHaveAttribute("data-state", "indeterminate");
        expect(
          within(header).getByText(inputBadge("19 optional checks need input")),
        ).toHaveClass("animate-needs-input-shake");

        fireEvent.click(header);
        const tool = await screen.findByRole("combobox", {
          name: "Tool that creates a task",
        });
        await waitFor(() => expect(tool).toBeEnabled());
        const taskRow = screen.getByRole("button", {
          name: /^Undeclared Task Creation Refused/,
        });
        expect(taskRow).toHaveTextContent("Needs input");
        // A picked check without its tool sits the run out: shown unchecked,
        // and locked until the tool is set.
        const typeCheck = screen.getByRole("checkbox", {
          name: "Run Result Type Discipline",
        });
        expect(typeCheck).toHaveAttribute("data-state", "unchecked");
        expect(typeCheck).toBeDisabled();
        await user.click(
          screen.getByRole("combobox", { name: "Tool that creates a task" }),
        );
        await user.click(
          screen.getByRole("option", { name: toolOption("echo", "read-only") }),
        );
        expect(within(header).queryByText(/needs? input/)).toBeNull();
        expect(taskRow).toHaveTextContent("Input set");
        expect(typeCheck).toHaveAttribute("data-state", "checked");
        expect(typeCheck).toBeEnabled();

        await user.click(
          screen.getByRole("combobox", { name: "Tool that creates a task" }),
        );
        await user.click(screen.getByRole("option", { name: "Not set" }));
        expect(taskRow).toHaveTextContent("Needs input");
        fireEvent.click(header);
        expect(header).toHaveAttribute("aria-expanded", "false");
        expect(
          within(header).getByText(inputBadge("19 optional checks need input")),
        ).toBeInTheDocument();
      },
    );

    it.each([
      ["auto", "required"],
      ["auto", "optional"],
      ["2025-11-25", "required"],
      ["2025-11-25", "optional"],
    ])(
      "does not require a Tasks input on %s when a tool advertises %s task support",
      async (pin, taskSupport) => {
        mockListTools.mockResolvedValue({
          tools: [
            {
              name: "create_task",
              execution: { taskSupport },
              inputSchema: { type: "object", properties: {} },
              annotations: { readOnlyHint: true },
            },
          ],
        });
        const user = userEvent.setup();
        await toStep2(pin);
        const header = screen.getByRole("button", {
          name: /^Tasks.*checks selected$/,
        });
        await waitFor(() =>
          expect(within(header).queryByText(/needs? input/)).toBeNull(),
        );
        fireEvent.click(header);
        const taskRow = screen.getByRole("button", {
          name: /^Result Type Discipline/,
        });
        expect(within(taskRow).queryByText("Needs input")).toBeNull();
        const tool = screen.getByRole("combobox", {
          name: "Tool that creates a task",
        });
        await waitFor(() => expect(tool).toBeEnabled());
        expect(tool).toHaveTextContent("Not set");

        await user.click(tool);
        await user.click(
          screen.getByRole("option", { name: toolOption("create_task", "read-only") }),
        );
        expect(taskRow).toHaveTextContent("Input set");
        await user.click(tool);
        await user.click(screen.getByRole("option", { name: "Not set" }));
        expect(within(taskRow).queryByText("Needs input")).toBeNull();
        expect(within(header).queryByText(/needs? input/)).toBeNull();
      },
    );

    it.each(["auto", "2025-11-25"])(
      "keeps Tasks warnings on %s when the runner's automatic tool needs arguments",
      async (pin) => {
        mockListTools.mockResolvedValue({
          tools: [
            {
              name: "z_create",
              execution: { taskSupport: "required" },
              inputSchema: {
                type: "object",
                properties: { message: { type: "string" } },
                required: ["message"],
              },
            },
            {
              name: "a_create",
              execution: { taskSupport: "required" },
              inputSchema: { type: "object", properties: {} },
            },
            {
              name: "optional_create",
              execution: { taskSupport: "optional" },
              inputSchema: { type: "object", properties: {} },
            },
          ],
        });
        await toStep2(pin);
        const header = screen.getByRole("button", {
          name: /^Tasks.*checks selected$/,
        });
        fireEvent.click(header);
        await waitFor(() =>
          expect(
            screen.getByRole("combobox", {
              name: "Tool that creates a task",
            }),
          ).toBeEnabled(),
        );
        expect(
          within(header).getByText(inputBadge("19 optional checks need input")),
        ).toBeInTheDocument();
        expect(
          screen.getByRole("button", {
            name: /^Result Type Discipline/,
          }),
        ).toHaveTextContent("Needs input");
      },
    );

    it("still requires a Tasks input when a tool forbids task execution", async () => {
      mockListTools.mockResolvedValue({
        tools: [{ name: "echo", execution: { taskSupport: "forbidden" } }],
      });
      await toStep2("2025-11-25");
      const header = screen.getByRole("button", {
        name: /^Tasks.*checks selected$/,
      });
      fireEvent.click(header);
      await waitFor(() =>
        expect(
          screen.getByRole("combobox", {
            name: "Tool that creates a task",
          }),
        ).toBeEnabled(),
      );
      expect(
        within(header).getByText(inputBadge("19 optional checks need input")),
      ).toBeInTheDocument();
    });

    it("asks once for the shared Tasks tool and its answers", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await toStep2("auto");
      fireEvent.click(
        screen.getByRole("button", { name: /^Tasks.*checks selected$/ }),
      );
      const tool = await screen.findByRole("combobox", {
        name: "Tool that creates a task",
      });
      await waitFor(() => expect(tool).toBeEnabled());
      // One field: the other checks that call it point to it.
      expect(
        screen.getAllByRole("combobox", { name: "Tool that creates a task" }),
      ).toHaveLength(1);
      // Each check's own dropdown starts on it, with no "Use suite default" box.
      expect(
        screen.getAllByRole("combobox", { name: /^Tool that creates a task for / })
          .length,
      ).toBeGreaterThan(0);
      expect(
        screen.queryAllByRole("checkbox", { name: "Use suite default" }),
      ).toHaveLength(0);
      // The answers need a tool first.
      expect(
        screen.queryByRole("textbox", {
          name: "Answers to the task's questions (optional)",
        }),
      ).toBeNull();

      await user.click(tool);
      await user.click(screen.getByRole("option", { name: toolOption("echo", "read-only") }));

      const answers = screen.getByRole("textbox", {
        name: "Answers to the task's questions (optional)",
      });
      fireEvent.change(answers, { target: { value: "[1]" } });
      expect(screen.getByRole("button", { name: RUN_LABEL })).toBeDisabled();
      // An alert, so a screen reader reads it too.
      expect(screen.getByRole("alert")).toHaveTextContent(/Enter a JSON object/);
      // Past the routes' cap the run would only get a 400.
      fireEvent.change(answers, {
        target: { value: JSON.stringify({ confirm: "x".repeat(10_001) }) },
      });
      expect(screen.getByRole("alert")).toHaveTextContent(
        /under 10,000 characters/,
      );
      expect(screen.getByRole("button", { name: RUN_LABEL })).toBeDisabled();
      fireEvent.change(answers, {
        target: { value: '{"confirm": {"action": "accept"}}' },
      });
      expect(screen.getByRole("button", { name: RUN_LABEL })).toBeEnabled();

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() =>
        expect(mockRunTasks).toHaveBeenCalledWith("alpha", {
        runTimeoutSeconds: 300,
        remainingRunTimeoutMs: expect.any(Number),
        signal: expect.any(AbortSignal),
          toolName: "echo",
          protocolVersion: "2025-11-25",
          inputResponses: { confirm: { action: "accept" } },
        }),
      );
    });

    it("keeps the shared answers box when the flagged update check is hidden", async () => {
      enabledFlags.delete("conformance-tasks-update-check");
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await toStep2("auto");
      fireEvent.click(
        screen.getByRole("button", { name: /^Tasks.*checks selected$/ }),
      );
      const tool = await screen.findByRole("combobox", {
        name: "Tool that creates a task",
      });
      await waitFor(() => expect(tool).toBeEnabled());
      await user.click(tool);
      await user.click(screen.getByRole("option", { name: toolOption("echo", "read-only") }));

      expect(
        screen.queryByText(TASKS_CHECK_CATALOG["tasks-update-ack-shape"].title),
      ).toBeNull();
      expect(
        screen.queryByRole("textbox", {
          name: "Answers to the task's questions (optional)",
        }),
      ).toBeInTheDocument();
    });

    it("lists the tools once for every field, across pages", async () => {
      mockListTools.mockReset();
      mockListTools
        .mockResolvedValueOnce({
          tools: [{ name: "echo", annotations: { readOnlyHint: true } }],
          nextCursor: "page-2",
        })
        .mockResolvedValueOnce({
          tools: [{ name: "ask_user", annotations: { readOnlyHint: true } }],
        });
      const user = userEvent.setup();
      await openProtocolChecks();

      await user.click(
        screen.getByRole("combobox", { name: "Tool that asks for input" }),
      );
      expect(
        screen.getByRole("option", { name: toolOption("ask_user", "read-only") }),
      ).toBeInTheDocument();
      // Two fields, two pages: one call per page, not one per field.
      expect(mockListTools).toHaveBeenCalledTimes(2);
      expect(mockListTools).toHaveBeenLastCalledWith(
        expect.objectContaining({ cursor: "page-2" }),
      );
    });

    it("says when the server pages past what can be listed", async () => {
      // Never stops paging: the list stops at its cap and says so.
      mockListTools.mockReset();
      mockListTools.mockResolvedValue({
        tools: [{ name: "echo", annotations: { readOnlyHint: true } }],
        nextCursor: "more",
      });
      await openProtocolChecks();

      expect(mockListTools).toHaveBeenCalledTimes(50);
      expect(
        screen.getAllByText(/lists more tools than can be shown here/)[0],
      ).toBeInTheDocument();
    });

    it("never sends a tool for a check left out of the run", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();
      await user.click(
        screen.getByRole("combobox", { name: "Tool that emits logs" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );

      // The check and the advice that would call it are left out.
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Run Logs Require A Log Level" }),
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Run Logging capability declared" }),
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Run Stream Notifications Belong To The Request" }),
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Run Log Level Filtering" }),
      );
      expect(
        screen.queryByRole("combobox", { name: "Tool that emits logs" }),
      ).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
      expect(mockRunProtocol.mock.calls[0]![1]).not.toHaveProperty("probes");
      expect(mockRunProtocol.mock.calls[0]![1].readinessIds).not.toContain(
        "readiness-log-level-filtering",
      );
      expect(mockRunProtocol.mock.calls[0]![1].checkIds).not.toContain(
        "logging-capability-declared",
      );
      expect(mockRunProtocol.mock.calls[0]![1].checkIds).not.toContain(
        "modern-stream-notifications-relate-to-request",
      );
    });
  });
});
