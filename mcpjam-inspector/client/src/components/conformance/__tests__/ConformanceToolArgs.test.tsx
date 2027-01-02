import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ProbeCheckExtra } from "../ConformanceProbeField";
import { ConformanceToolArgs } from "../ConformanceToolArgs";

// The Raw JSON box is a code editor, which jsdom cannot type in.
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

const schema = {
  type: "object",
  properties: {
    message: { type: "string", description: "Text to log." },
    count: { type: "integer" },
  },
  required: ["message"],
};

function Editor({
  initial = {},
  inputSchema = schema as Record<string, unknown> | null,
  invalid = vi.fn(),
}: {
  initial?: Record<string, unknown>;
  /** `null`: the tool has no schema at all. */
  inputSchema?: Record<string, unknown> | null;
  invalid?: (invalid: boolean) => void;
}) {
  const [args, setArgs] = useState(initial);
  return (
    <>
      <ConformanceToolArgs
        inputSchema={inputSchema ?? undefined}
        argProperties={inputSchema?.properties as Record<string, unknown>}
        value={args}
        onChange={setArgs}
        onInvalidChange={invalid}
      />
      <output>{JSON.stringify(args)}</output>
    </>
  );
}
const sent = () => JSON.parse(screen.getByRole("status").textContent ?? "{}");

it("shows one field per listed argument and sends what is filled in", () => {
  render(<Editor />);
  expect(screen.getByText("message")).toBeInTheDocument();
  expect(screen.getByText("Text to log.")).toBeInTheDocument();
  expect(screen.getByText("Show optional argument (1)")).toBeInTheDocument();
  expect(screen.queryByRole("switch")).toBeNull();

  const [message, count] = screen.getAllByRole("textbox").concat(
    screen.queryAllByRole("spinbutton"),
  );
  fireEvent.change(message!, { target: { value: "hi" } });
  expect(sent()).toEqual({ message: "hi" });
  expect(count).toBeDefined();
});

it("starts from saved arguments", () => {
  render(<Editor initial={{ message: "saved" }} />);
  fireEvent.change(screen.getByDisplayValue("saved"), {
    target: { value: "new" },
  });
  expect(sent()).toEqual({ message: "new" });
});

it("keeps the free-form editor while a saved argument has no field, so it can be removed", () => {
  render(<Editor initial={{ message: "saved", extra: 1 }} />);
  expect(screen.getByRole("switch")).toBeInTheDocument();
  expect(screen.queryByText(/optional argument/)).toBeNull();
  expect(sent()).toEqual({ message: "saved", extra: 1 });
});

it("shows nothing to fill in for a tool that takes no arguments", () => {
  const { container } = render(<Editor inputSchema={{ type: "object" }} />);
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByRole("button", { name: "Add argument" })).toBeNull();
  expect(container.querySelector("textarea, input")).toBeNull();
});

it("keeps saved arguments visible for a tool that takes none, so they can be removed", () => {
  render(<Editor inputSchema={{ type: "object" }} initial={{ arg: "" }} />);
  expect(screen.getByRole("switch")).toBeInTheDocument();
});

it("keeps the free-form editor when the tool has no schema", () => {
  render(<Editor inputSchema={null} />);
  expect(screen.getByRole("switch")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Add argument" }),
  ).toBeInTheDocument();
});

it("reports a JSON box that does not parse, and sends nothing from it", () => {
  const invalid = vi.fn();
  render(
    <Editor
      invalid={invalid}
      inputSchema={{
        type: "object",
        properties: { filter: { type: "object" } },
        required: ["filter"],
      }}
    />,
  );
  const box = screen.getByPlaceholderText("Enter object as JSON");
  fireEvent.change(box, { target: { value: "{" } });
  expect(invalid).toHaveBeenLastCalledWith(true);
  expect(sent()).toEqual({});
  fireEvent.change(box, { target: { value: '{"a":1}' } });
  expect(invalid).toHaveBeenLastCalledWith(false);
  expect(sent()).toEqual({ filter: { a: 1 } });
});

it("leaves an emptied required box out", () => {
  render(<Editor initial={{ message: "hi" }} />);
  fireEvent.change(screen.getByDisplayValue("hi"), { target: { value: "" } });
  expect(sent()).toEqual({});
});

it("does not block on an emptied optional JSON box", () => {
  const invalid = vi.fn();
  render(
    <Editor
      invalid={invalid}
      inputSchema={{ type: "object", properties: { filter: { type: "object" } } }}
    />,
  );
  const box = screen.getByPlaceholderText("Enter object as JSON");
  fireEvent.change(box, { target: { value: "{" } });
  expect(invalid).toHaveBeenLastCalledWith(true);
  expect(screen.getByText(/"filter" must be valid JSON/)).toBeInTheDocument();
  fireEvent.change(box, { target: { value: "" } });
  expect(invalid).toHaveBeenLastCalledWith(false);
  expect(sent()).toEqual({});
});

it("reports malformed JSON in the free-form editor", () => {
  const invalid = vi.fn();
  // A saved argument with no field keeps the free-form editor.
  render(<Editor invalid={invalid} initial={{ a: 1 }} />);
  const raw = screen.queryByRole("textbox", { name: "Arguments" });
  if (!raw) fireEvent.click(screen.getByRole("switch"));
  fireEvent.change(screen.getByRole("textbox", { name: "Arguments" }), {
    target: { value: "[1]" },
  });
  expect(invalid).toHaveBeenLastCalledWith(true);
});

it("sends the schema defaults the form shows when a tool is picked", () => {
  render(
    <Editor
      inputSchema={{
        type: "object",
        properties: { level: { type: "string", default: "warning" } },
      }}
    />,
  );
  // Set, so not folded away: the form shows all it sends.
  expect(screen.getByDisplayValue("warning")).toBeVisible();
  expect(sent()).toEqual({ level: "warning" });
});

it("shows a default left out of the saved arguments as not set", () => {
  render(
    <Editor
      initial={{ message: "hi" }}
      inputSchema={{
        type: "object",
        properties: {
          message: { type: "string" },
          notify: { type: "boolean", default: true },
        },
        required: ["message"],
      }}
    />,
  );
  const notify = screen.getByRole("combobox", { hidden: true });
  expect(notify).toHaveValue("");
  fireEvent.change(notify, { target: { value: "false" } });
  expect(sent()).toEqual({ message: "hi", notify: false });
  fireEvent.change(notify, { target: { value: "" } });
  expect(sent()).toEqual({ message: "hi" });
});

it("keeps an omitted S488 argument unset when reopening a saved tool", () => {
  const onProbesChange = vi.fn();
  render(
    <ProbeCheckExtra
      checkId="modern-param-header-not-expected-when-absent"
      checkTitle={() => "No Mcp-Param Header for Absent Arguments"}
      isPicked={() => true}
      tools={{
        status: "ready",
        tools: [
          {
            name: "region-tool",
            readOnly: true,
            destructive: false,
            hasOutputSchema: false,
            inputSchema: {
              type: "object",
              properties: {
                region: {
                  type: "string",
                  "x-mcp-header": "Region",
                  default: "eu",
                },
              },
            },
          },
        ],
      }}
      probes={{ absentParamHeaderProbe: { toolName: "region-tool" } }}
      onProbesChange={onProbesChange}
    />,
  );
  const region = screen.getByPlaceholderText("Enter region");
  expect(region).toHaveValue("");
  expect(onProbesChange).not.toHaveBeenCalled();
  fireEvent.change(region, { target: { value: "eu" } });
  expect(onProbesChange).toHaveBeenLastCalledWith({
    absentParamHeaderProbe: {
      toolName: "region-tool",
      arguments: { region: "eu" },
    },
  });
});

it("keeps an editor when the schema requires arguments it does not list", () => {
  render(<Editor inputSchema={{ type: "object", required: ["id"] }} />);
  expect(screen.getByRole("button", { name: "Add argument" })).toBeInTheDocument();
});

it("shows nothing for a tool that takes no arguments", () => {
  const { container } = render(
    <Editor inputSchema={{ type: "object", properties: {} }} />,
  );
  expect(container.querySelector("[data-slot]")).toBeNull();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByRole("button", { name: "Add argument" })).toBeNull();
});

it("switches between the form and Raw JSON without changing what is sent", () => {
  render(<Editor initial={{ message: "hi", count: 2 }} />);
  fireEvent.click(screen.getByRole("button", { name: "Raw JSON" }));
  expect(sent()).toEqual({ message: "hi", count: 2 });
  fireEvent.click(screen.getByRole("button", { name: "Form" }));
  expect(screen.getByDisplayValue("hi")).toBeVisible();
  expect(screen.getByDisplayValue("2")).toBeVisible();
  expect(sent()).toEqual({ message: "hi", count: 2 });
});

it("sends what is typed as Raw JSON, and blocks while it does not parse", () => {
  const invalid = vi.fn();
  render(<Editor initial={{ message: "hi" }} invalid={invalid} />);
  fireEvent.click(screen.getByRole("button", { name: "Raw JSON" }));
  const box = screen.getByRole("textbox", { name: "Tool arguments" });
  fireEvent.change(box, { target: { value: '{"message":' } });
  expect(invalid).toHaveBeenLastCalledWith(true);
  expect(screen.getByRole("button", { name: "Form" })).toBeDisabled();
  expect(sent()).toEqual({ message: "hi" });
  // Valid JSON, so the editor itself has nothing to say about it.
  fireEvent.change(box, { target: { value: "[]" } });
  expect(invalid).toHaveBeenLastCalledWith(true);
  expect(screen.getByText(/must be a JSON object/)).toBeVisible();
  // An argument the schema does not list must not swap the editor mid-word.
  fireEvent.change(box, { target: { value: '{"message":"yo","m":1}' } });
  expect(invalid).toHaveBeenLastCalledWith(false);
  expect(box).toBeInTheDocument();
  expect(box).toHaveValue('{"message":"yo","m":1}');
  expect(screen.queryByText(/must be a JSON object/)).toBeNull();
  expect(sent()).toEqual({ message: "yo", m: 1 });
});

it("does not bring a default back after Raw JSON removes it", () => {
  render(
    <Editor
      inputSchema={{
        type: "object",
        properties: { level: { type: "string", default: "warning" } },
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Raw JSON" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Tool arguments" }), {
    target: { value: "{}" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Form" }));
  expect(screen.getByPlaceholderText("Enter level")).toHaveValue("");
  expect(sent()).toEqual({});
});

it("shows a required yes/no argument left out of Raw JSON as not picked", () => {
  render(
    <Editor
      inputSchema={{
        type: "object",
        properties: {
          message: { type: "string" },
          enabled: { type: "boolean", default: true },
        },
        required: ["message", "enabled"],
      }}
    />,
  );
  expect(sent()).toEqual({ enabled: true });
  fireEvent.click(screen.getByRole("button", { name: "Raw JSON" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Tool arguments" }), {
    target: { value: '{"message":"hi"}' },
  });
  fireEvent.click(screen.getByRole("button", { name: "Form" }));
  const enabled = screen.getByRole("combobox", { name: /enabled/ });
  expect(enabled).toHaveDisplayValue("Select an option");
  expect(enabled).toBeRequired();

  fireEvent.change(screen.getByRole("textbox", { name: /message/ }), {
    target: { value: "hello" },
  });
  expect(sent()).toEqual({ message: "hello" });
  fireEvent.change(enabled, { target: { value: "false" } });
  expect(sent()).toEqual({ message: "hello", enabled: false });
});

it("keeps an empty text saved on purpose when another argument changes", () => {
  render(
    <Editor
      initial={{ message: "", tone: "warm" }}
      inputSchema={{
        type: "object",
        properties: { message: { type: "string" }, tone: { type: "string" } },
      }}
    />,
  );
  fireEvent.change(screen.getByRole("textbox", { name: /tone/ }), {
    target: { value: "cold" },
  });
  expect(sent()).toEqual({ message: "", tone: "cold" });
  const message = screen.getByRole("textbox", { name: /message/ });
  fireEvent.change(message, { target: { value: "hi" } });
  fireEvent.change(message, { target: { value: "" } });
  expect(sent()).toEqual({ tone: "cold" });
});

it.each([[[]], [["mode"]]])(
  "tells an empty choice from one not made (required: %j)",
  (required) => {
    render(
      <Editor
        initial={{ message: "hi" }}
        inputSchema={{
          type: "object",
          properties: {
            message: { type: "string" },
            mode: { type: "string", enum: ["", "fast"] },
          },
          required: ["message", ...required],
        }}
      />,
    );
    const mode = screen.getByRole("combobox", { name: /mode/, hidden: true });
    const unset = required.length > 0 ? "Select an option" : "Not set";
    expect(mode).toHaveDisplayValue(unset);
    const pick = (name: string) =>
      fireEvent.change(mode, {
        target: {
          value: within(mode).getByRole<HTMLOptionElement>("option", {
            name,
            hidden: true,
          }).value,
        },
      });

    pick("(empty)");
    expect(sent()).toEqual({ message: "hi", mode: "" });
    expect(mode).toHaveDisplayValue("(empty)");
    fireEvent.change(screen.getByRole("textbox", { name: /message/ }), {
      target: { value: "hello" },
    });
    expect(sent()).toEqual({ message: "hello", mode: "" });
    if (required.length > 0) return;
    pick("Not set");
    expect(sent()).toEqual({ message: "hello" });
  },
);

it("shows a saved value its list does not have, since it is sent", () => {
  render(
    <Editor
      initial={{ mode: "slow" }}
      inputSchema={{
        type: "object",
        properties: { mode: { type: "string", enum: ["fast"] } },
      }}
    />,
  );
  expect(screen.getByRole("combobox")).toHaveDisplayValue("slow");
});
