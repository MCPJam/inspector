import { useState } from "react";
import { describe, it, expect, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createConnectedServer,
  createHttpServerConfig,
} from "@/test/factories";
import type { ConformanceDefaults } from "@/hooks/use-conformance-server-data";
import { ConformanceSettings } from "../ConformanceSettings";
import { SavedRunSettings } from "../ConformanceRunActions";
const toolsMock = vi.hoisted(() => ({ outputSchema: true }));
// The answers box is a code editor, which jsdom cannot type in.
vi.mock("@/components/events/SubscribeForm", () => ({
  EventJsonEditor: ({
    label,
    value,
    onChange,
  }: {
    label: string;
    value: string;
    onChange: (value: string) => void;
  }) => (
    <textarea
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));
// The update check and its answers box are behind a flag; these tests cover it.
vi.mock("posthog-js/react", () => ({
  useFeatureFlagEnabled: (key: string) =>
    key === "conformance-tasks-update-check",
}));
// Exercise the real input rows without mounting every unrelated check on
// each edit. Keep the Tasks suite intact for its selection and override tests.
vi.mock("../conformance-catalogs", async (original) => {
  const catalogs = await original<typeof import("../conformance-catalogs")>();
  const { GROUP_LEADS, LOG_LEVEL_ADVICE } =
    await import("@/shared/conformance-own-input-probes");
  const checks = new Set<string>(Object.values(GROUP_LEADS));
  return {
    ...catalogs,
    protocolCatalog: () =>
      catalogs.protocolCatalog("auto").filter(({ id }) => checks.has(id)),
    protocolAdviceCatalog: () =>
      catalogs
        .protocolAdviceCatalog("auto")
        .filter(({ id }) => id === LOG_LEVEL_ADVICE),
    appsCatalog: () => [],
    oauthCatalog: () => [],
    OAUTH_ADVICE_CATALOG: [],
  };
});
vi.mock("../ConformanceProbeField", async (original) => ({
  ...(await original<typeof import("../ConformanceProbeField")>()),
  useProbeTools: () => ({
    status: "ready",
    tools: [
      {
        name: "echo",
        readOnly: true,
        destructive: false,
        hasOutputSchema: false,
      },
      {
        name: "output",
        readOnly: true,
        destructive: false,
        hasOutputSchema: toolsMock.outputSchema,
      },
    ],
  }),
}));
const server = createConnectedServer({
  name: "alpha",
  config: createHttpServerConfig("https://example.com/mcp"),
});
const initial: ConformanceDefaults = {
  selection: {},
  inputs: {
    logProbe: { toolName: "echo", level: "info" },
    inputRequiredProbe: { toolName: "echo" },
    toolCallProbe: { toolName: "output" },
    tasksProbe: { toolName: "echo", inputResponses: { confirm: true } },
  },
};
function Harness({
  saved,
  onSave,
  selection = initial.selection,
}: {
  saved: boolean;
  onSave: ReturnType<typeof vi.fn>;
  selection?: ConformanceDefaults["selection"];
}) {
  const [value, setValue] = useState({ ...initial, selection });
  const save = async (
    selection: ConformanceDefaults["selection"],
    inputs: ConformanceDefaults["inputs"],
  ) => {
    await onSave(selection, inputs);
    setValue({
      selection,
      inputs: Object.fromEntries(Object.entries(inputs).reverse()),
    });
  };
  return saved ? (
    <SavedRunSettings
      serverName="alpha"
      onBack={vi.fn()}
      settings={{
        loaded: true,
        defaults: { alpha: value.selection },
        inputs: { alpha: value.inputs },
        servers: { alpha: server },
        save: (_name, selection, inputs) => save(selection, inputs ?? {}),
      }}
    />
  ) : (
    <ConformanceSettings
      serverName="alpha"
      server={server}
      defaults={value.selection}
      inputs={value.inputs}
      onSave={save}
      onBack={vi.fn()}
    />
  );
}
describe("Settings header", () => {
  it.each([false, true])(
    "uses the same Back as a run's page (saved: %s)",
    (saved) => {
      render(<Harness saved={saved} onSave={vi.fn(async () => {})} />);
      // The shared detail header's Back: bordered, with an arrow, not a
      // bare text link.
      const back = screen.getByTestId("conformance-settings-back");
      expect(back).toBe(screen.getByRole("button", { name: "Back" }));
      expect(back).toHaveClass("border");
      expect(
        screen.getByRole("heading", { name: "alpha Conformance Settings" }),
      ).toBeInTheDocument();
    },
  );
});

describe("Settings inputs", () => {
  it("keeps a saved output tool visible when no tool declares an output schema", async () => {
    toolsMock.outputSchema = false;
    try {
      const user = userEvent.setup();
      render(<Harness saved={false} onSave={vi.fn(async () => {})} />);
      // The saved tool is still called, so the user must see it to clear it.
      const field = screen.getByRole("combobox", {
        name: "Tool to check output",
      });
      // The server still lists it, so it is not shown as missing.
      expect(field).toHaveTextContent("output·read-only");
      expect(
        screen.getByText(
          "This tool no longer declares an output schema. It is still called, but its result cannot be checked. Pick another tool or clear it.",
        ),
      ).toBeInTheDocument();
      const box = screen.getByRole("checkbox", {
        name: "Run Tool Output Schema Honored",
      });
      expect(box.closest("label")!.parentElement).not.toHaveClass(
        "opacity-50",
      );
      await user.click(field);
      await user.click(screen.getByRole("option", { name: "Not set" }));
      // Cleared, the check has nothing to grade: shaded, no field.
      await waitFor(() =>
        expect(
          screen.queryByRole("combobox", { name: "Tool to check output" }),
        ).toBeNull(),
      );
      expect(box.closest("label")!.parentElement).toHaveClass("opacity-50");
    } finally {
      toolsMock.outputSchema = true;
    }
  });

  it.each([false, true])(
    "shows the tool inputs and saves the log level (saved: %s)",
    async (saved) => {
      const user = userEvent.setup();
      const onSave = vi.fn(async () => {});
      render(<Harness saved={saved} onSave={onSave} />);
      for (const name of [
        "Tool that emits logs",
        "Tool that asks for input",
        "Tool to check output",
        "Tool that creates a task",
      ])
        expect(screen.getByRole("combobox", { name })).toBeInTheDocument();
      await user.click(
        screen.getByRole("combobox", { name: "Log level to request" }),
      );
      await user.click(screen.getByRole("option", { name: "debug" }));
      // The level belongs to the log level advice, which has its own tool.
      await waitFor(() =>
        expect(onSave).toHaveBeenLastCalledWith(
          expect.anything(),
          expect.objectContaining({
            logLevelOverride: { toolName: "echo", level: "debug" },
          }),
        ),
      );
    },
  );

  it.each([false, true])(
    "blocks invalid task answers, saves corrections and clears the task (saved: %s)",
    async (saved) => {
      const user = userEvent.setup();
      const onSave = vi.fn(async () => {});
      render(<Harness saved={saved} onSave={onSave} />);
      const answers = screen.getByRole("textbox", {
        name: "Answers to the task's questions (optional)",
      });
      fireEvent.change(answers, { target: { value: "[1]" } });
      expect(screen.getByTestId("conformance-settings-back")).toBeDisabled();
      await act(async () => {});
      expect(onSave).not.toHaveBeenCalled();
      fireEvent.change(answers, { target: { value: '{"confirm":false}' } });
      await waitFor(() =>
        expect(onSave).toHaveBeenLastCalledWith(
          expect.anything(),
          expect.objectContaining({
            tasksProbe: {
              toolName: "echo",
              inputResponses: { confirm: false },
            },
          }),
        ),
      );
      await waitFor(() =>
        expect(screen.getByTestId("conformance-settings-back")).toBeEnabled(),
      );
      await user.click(
        screen.getByRole("combobox", { name: "Tool that creates a task" }),
      );
      await user.click(screen.getByRole("option", { name: "Not set" }));
      await waitFor(() =>
        expect(onSave.mock.calls.at(-1)?.[1]).not.toHaveProperty("tasksProbe"),
      );
    },
  );
  it.each([false, true])(
    "blocks malformed arguments and saves special JSON keys (saved: %s)",
    async (saved) => {
      const onSave = vi.fn(async () => {});
      render(<Harness saved={saved} onSave={onSave} />);
      const field = screen
        .getByRole("combobox", { name: "Tool that emits logs" })
        .parentElement!.closest("div.space-y-2")!;
      fireEvent.click(within(field).getByRole("switch"));
      const args = within(field).getByRole("textbox", { name: "Arguments" });
      fireEvent.change(args, { target: { value: "[1]" } });
      expect(screen.getByTestId("conformance-settings-back")).toBeDisabled();
      expect(onSave).not.toHaveBeenCalled();
      fireEvent.change(args, {
        target: { value: '{"filter":{"$gt":5},"año":2026}' },
      });
      await waitFor(() =>
        expect(onSave).toHaveBeenLastCalledWith(
          {},
          expect.objectContaining({
            ...initial.inputs,
            logProbe: {
              toolName: "echo",
              level: "info",
              arguments: { filter: { $gt: 5 }, año: 2026 },
            },
          }),
        ),
      );
      await waitFor(() =>
        expect(screen.getByTestId("conformance-settings-back")).toBeEnabled(),
      );
      expect(screen.getByRole("textbox", { name: "Arguments" })).toBe(args);
    },
  );
  it("shows an off check's tool field while its row is open, without blocking on it", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async () => {});
    render(
      <Harness
        saved={false}
        onSave={onSave}
        selection={{ protocol: [], tasks: [] }}
      />,
    );
    const taskField = () =>
      screen.queryByRole("combobox", {
        name: "Tool that creates a task for Result Type Discipline",
      });
    const outputField = () =>
      screen.queryByRole("combobox", { name: "Tool to check output" });
    expect(taskField()).toBeNull();
    expect(outputField()).toBeNull();
    // The suite default and the badge stay with the suite off.
    expect(
      screen.getByRole("combobox", { name: "Tool that creates a task" }),
    ).toHaveTextContent("echo");
    const taskRow = screen.getByRole("button", {
      name: /^Result Type Discipline/,
    });
    expect(within(taskRow).getByText("Input set")).toBeInTheDocument();

    await user.click(taskRow);
    expect(taskField()).toHaveTextContent("echo");
    await user.click(taskRow);
    expect(taskField()).toBeNull();

    await user.click(
      screen.getByRole("button", { name: /^Tool Output Schema Honored/ }),
    );
    const field = outputField()!.parentElement!.closest("div.space-y-2")!;
    fireEvent.click(within(field).getByRole("switch"));
    fireEvent.change(within(field).getByRole("textbox", { name: "Arguments" }), {
      target: { value: "[1]" },
    });
    // The check is off, so its tool is not called yet: Back stays usable and
    // another change still saves.
    expect(screen.getByTestId("conformance-settings-back")).toBeEnabled();
    await user.click(screen.getByRole("checkbox", { name: "Run Tasks" }));
    await waitFor(() =>
      expect(onSave).toHaveBeenLastCalledWith(
        expect.objectContaining({ protocol: [] }),
        expect.anything(),
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("conformance-settings-back")).toBeEnabled(),
    );
    await user.click(
      screen.getByRole("checkbox", { name: "Run Tool Output Schema Honored" }),
    );
    await act(async () => {});
    // Picked, its draft holds later saves back.
    const saves = onSave.mock.calls.length;
    await user.click(screen.getByRole("checkbox", { name: "Run Tasks" }));
    await act(async () => {});
    expect(onSave).toHaveBeenCalledTimes(saves);
    expect(screen.getByTestId("conformance-settings-back")).toBeDisabled();
  });

  it("keeps the picked advice's bad log tool draft blocking after an off logs row closes", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async () => {});
    render(
      <Harness
        saved={false}
        onSave={onSave}
        selection={{
          protocol: ["modern-tool-output-schema-conformant"],
          tasks: [],
        }}
      />,
    );
    const logFields = () =>
      screen.queryAllByRole("combobox", { name: /^Tool that emits logs/ });
    // The advice is picked and the logging check is off, so only the advice
    // has a log tool field. Its row starts closed, so open it first.
    expect(logFields()).toHaveLength(1);
    await user.click(
      screen.getByRole("button", { name: /^Log Level Filtering/ }),
    );
    const field = logFields()[0].parentElement!.closest("div.space-y-2")!;
    fireEvent.click(within(field).getByRole("switch"));
    fireEvent.change(within(field).getByRole("textbox", { name: "Arguments" }), {
      target: { value: "[1]" },
    });
    expect(screen.getByTestId("conformance-settings-back")).toBeDisabled();

    const logsRow = screen.getByRole("button", {
      name: /^Logs Require A Log Level/,
    });
    await user.click(logsRow);
    expect(logFields()).toHaveLength(2);
    await user.click(logsRow);
    expect(logFields()).toHaveLength(1);
    await act(async () => {});
    expect(screen.getByTestId("conformance-settings-back")).toBeDisabled();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("updates untouched inputs from shared defaults", () => {
    const props = {
      serverName: "alpha",
      server,
      onSave: vi.fn(),
      onBack: vi.fn(),
    };
    const { rerender } = render(
      <ConformanceSettings {...props} inputs={initial.inputs} />,
    );
    rerender(
      <ConformanceSettings
        {...props}
        inputs={{
          ...initial.inputs,
          tasksProbe: { toolName: "echo", inputResponses: { confirm: false } },
        }}
      />,
    );
    expect(
      screen.getByRole("textbox", {
        name: "Answers to the task's questions (optional)",
      }),
    ).toHaveValue(JSON.stringify({ confirm: false }, null, 2));
  });
  it("retries a failed saved-server defaults read before opening the editor", async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(initial);
    render(
      <SavedRunSettings
        serverName="alpha"
        onBack={vi.fn()}
        settings={{
          loaded: true,
          load,
          servers: { alpha: server },
          save: vi.fn(),
        }}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Loading defaults");
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load your saved inputs. Try again.",
    );
    expect(
      screen.queryByRole("combobox", { name: "Tool that emits logs" }),
    ).toBeNull();
    fireEvent.click(retry);
    expect(
      await screen.findByRole("combobox", { name: "Tool that emits logs" }),
    ).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("offers connection and sign-in without changing the fixed server", async () => {
    const connect = vi
      .fn()
      .mockResolvedValueOnce("reauth")
      .mockResolvedValueOnce("ready");
    render(
      <ConformanceSettings
        serverName="alpha"
        server={{ ...server, connectionStatus: "disconnected" }}
        inputs={initial.inputs}
        onSave={vi.fn()}
        onBack={vi.fn()}
        onConnectServer={connect}
      />,
    );
    // Look inside the connect box only: the page holds a closed field for
    // every check, and a page-wide button search is too slow.
    const box = within(
      screen.getByText("Connect this server to list its tools.")
        .parentElement as HTMLElement,
    );
    fireEvent.click(box.getByRole("button", { name: "Connect" }));
    fireEvent.click(await box.findByRole("button", { name: "Sign in" }));
    await waitFor(() =>
      expect(connect).toHaveBeenLastCalledWith("alpha", { signIn: true }),
    );
    expect(
      screen.getByRole("heading", { name: "alpha Conformance Settings" }),
    ).toBeInTheDocument();
  });
});

describe("Settings run timeout", () => {
  it("shows the saved run's timeout and saves a change from its Settings", async () => {
    const saveTimeout = vi.fn(
      async (_name: string, _seconds: number | null) => {},
    );
    render(
      <SavedRunSettings
        serverName="alpha"
        onBack={vi.fn()}
        settings={{
          loaded: true,
          defaults: { alpha: {} },
          inputs: { alpha: {} },
          servers: { alpha: server },
          save: vi.fn(async () => {}),
          timeouts: { alpha: 120 },
          saveTimeout,
        }}
      />,
    );
    // Run Timeout comes first, above Default Checks.
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual(["Run Timeout", "Default Checks"]);
    const field = screen.getByLabelText("Total run timeout (seconds)");
    expect(field).toHaveValue(120);
    fireEvent.change(field, { target: { value: "60" } });
    fireEvent.blur(field);
    await waitFor(() => expect(saveTimeout).toHaveBeenCalledWith("alpha", 60));
  });

  it("holds Back while the timeout is invalid", async () => {
    render(
      <ConformanceSettings
        serverName="alpha"
        server={server}
        defaults={{}}
        inputs={{}}
        onSave={vi.fn(async () => {})}
        onSaveTimeout={vi.fn(async () => {})}
        onBack={vi.fn()}
      />,
    );
    const field = screen.getByLabelText("Total run timeout (seconds)");
    fireEvent.change(field, { target: { value: "0" } });
    fireEvent.blur(field);
    await waitFor(() =>
      expect(screen.getByTestId("conformance-settings-back")).toBeDisabled(),
    );
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.blur(field);
    await waitFor(() =>
      expect(screen.getByTestId("conformance-settings-back")).toBeEnabled(),
    );
  });

  it("leaves on the first Back click straight from an edited timeout", async () => {
    // Pressing Back blurs the field, which starts the save; Back must not
    // turn off under the click.
    const user = userEvent.setup();
    const onBack = vi.fn();
    let finish: () => void = () => {};
    const onSaveTimeout = vi.fn(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    render(
      <ConformanceSettings
        serverName="alpha"
        server={server}
        defaults={{}}
        inputs={{}}
        onSave={vi.fn(async () => {})}
        onSaveTimeout={onSaveTimeout}
        onBack={onBack}
      />,
    );
    const field = screen.getByLabelText("Total run timeout (seconds)");
    await user.clear(field);
    await user.type(field, "90");
    await user.click(screen.getByTestId("conformance-settings-back"));
    expect(onSaveTimeout).toHaveBeenCalledWith(90);
    expect(onBack).toHaveBeenCalledTimes(1);
    finish();
  });

  it("has no timeout section where the timeout cannot be saved", () => {
    render(<Harness saved={false} onSave={vi.fn(async () => {})} />);
    expect(screen.queryByRole("heading", { name: "Run Timeout" })).toBeNull();
  });
});
