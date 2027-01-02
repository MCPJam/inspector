import type { ComponentProps } from "react";
import { useState } from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import {
  createConnectedServer,
  createHttpServerConfig,
  createServerConfig,
} from "@/test/factories";
import type { ConformanceProbes } from "@/hooks/use-conformance-probes";
import type {
  ConformanceSelection,
  ProtocolVersionPin,
} from "@/hooks/use-conformance-run";
import { ConformanceChecksEditor } from "../ConformanceChecksEditor";
import type { ConformanceCheckPicker } from "../ConformanceCheckPicker";

type PickerProps = ComponentProps<typeof ConformanceCheckPicker>;
const URI_CHECK = "prompt-embedded-resource-uri-valid";
const PROMPT_CHECKS = [URI_CHECK] as const;

vi.mock("../ConformanceCheckPicker", () => ({
  ConformanceCheckPicker: (props: PickerProps) =>
    PROMPT_CHECKS.map((id) => {
      const selected = props.selection.protocol ?? PROMPT_CHECKS;
      const isPicked = selected.includes(id);
      return (
        <section key={id} aria-label={id}>
          <button
            onClick={() =>
              props.onChange({
                ...props.selection,
                protocol: isPicked
                  ? selected.filter((check) => check !== id)
                  : [...selected, id],
              })
            }
          >
            Toggle prompt check
          </button>
          <output aria-label={`${id} input`}>
            {props.checkInputStatus?.("protocol", id) ?? "none"}
          </output>
          {props.renderCheckExtra?.(
            "protocol",
            id,
            () => isPicked,
            () => id,
            true,
          )}
        </section>
      );
    }),
}));

vi.mock("../ConformanceProbeField", () => ({
  useProbeTools: () => ({ status: "ready", tools: [], truncated: false }),
  ProbeCheckExtra: () => null,
}));

vi.mock("@/lib/apis/mcp-prompts-api", () => ({
  listPrompts: vi
    .fn()
    .mockResolvedValue([
      { name: "hello-prompt", arguments: [{ name: "name" }] },
    ]),
}));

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

function Editor({
  stdio = false,
  noPick = false,
  capabilities,
}: {
  stdio?: boolean;
  /** Start with no prompt picked. */
  noPick?: boolean;
  /** The capabilities the connected server declared. */
  capabilities?: Record<string, unknown>;
}) {
  const [server, setServer] = useState(() =>
    createConnectedServer({
      name: "server",
      config: stdio
        ? createServerConfig()
        : createHttpServerConfig("http://localhost:8787/mcp"),
      ...(capabilities
        ? { initializationInfo: { serverCapabilities: capabilities } as never }
        : {}),
    }),
  );
  const [selection, setSelection] = useState<ConformanceSelection>({});
  const [probes, setProbes] = useState<ConformanceProbes>(
    noPick
      ? {}
      : { promptOverrides: { [URI_CHECK]: { promptName: "hello-prompt" } } },
  );
  const [valid, setValid] = useState(true);

  return (
    <>
      <ConformanceChecksEditor
        server={server}
        versionPin={"2025-11-25" as ProtocolVersionPin}
        selection={selection}
        onChange={setSelection}
        probes={probes}
        onProbesChange={setProbes}
        onValidChange={setValid}
      />
      <button disabled={!valid}>Run</button>
      <button
        onClick={() =>
          setServer((current) => ({
            ...current,
            connectionStatus:
              current.connectionStatus === "connected"
                ? "disconnected"
                : "connected",
          }))
        }
      >
        Toggle connection
      </button>
    </>
  );
}

it("clears invalid prompt drafts when reconnecting remounts the row", async () => {
  const user = userEvent.setup();
  render(<Editor />);

  const row = within(screen.getByRole("region", { name: URI_CHECK }));
  await user.click(await row.findByRole("button", { name: "Raw JSON" }));
  const argumentsField = row.getByRole("textbox", { name: "Prompt arguments" });
  fireEvent.change(argumentsField, { target: { value: "not-json" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Run" })).toBeDisabled());

  await user.click(screen.getByRole("button", { name: "Toggle connection" }));
  await user.click(screen.getByRole("button", { name: "Toggle connection" }));

  await waitFor(() => expect(screen.getByRole("button", { name: "Run" })).toBeEnabled());
});

it("blocks Run on invalid prompt arguments until they are fixed or the check is off", async () => {
  const user = userEvent.setup();
  render(<Editor />);

  const row = within(screen.getByRole("region", { name: URI_CHECK }));
  const args = { name: "Prompt arguments" };
  expect(row.getByRole("combobox")).toHaveTextContent("hello-prompt");
  await user.click(await row.findByRole("button", { name: "Raw JSON" }));

  fireEvent.change(row.getByRole("textbox", args), {
    target: { value: "not-json" },
  });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Run" })).toBeDisabled(),
  );
  fireEvent.change(row.getByRole("textbox", args), {
    target: { value: '{"name":"Ada"}' },
  });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Run" })).toBeEnabled(),
  );

  fireEvent.change(row.getByRole("textbox", args), {
    target: { value: "not-json" },
  });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Run" })).toBeDisabled(),
  );
  await user.click(row.getByRole("button", { name: "Toggle prompt check" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Run" })).toBeEnabled(),
  );
});

it("shows no prompt picker for a stdio server, where the Protocol suite never runs", () => {
  render(<Editor stdio />);

  const row = within(screen.getByRole("region", { name: URI_CHECK }));
  expect(row.queryByRole("combobox", { name: "Prompt" })).toBeNull();
});

it.each([
  { case: "the server has prompts", capabilities: { prompts: {} }, status: "missing" },
  { case: "it is not known yet whether the server has prompts", capabilities: undefined, status: "missing" },
  { case: "the server has no prompts", capabilities: { tools: {} }, status: "missing" },
])("needs a prompt picked when $case", ({ capabilities, status }) => {
  render(<Editor noPick capabilities={capabilities} />);
  expect(screen.getByRole("status", { name: `${URI_CHECK} input` })).toHaveTextContent(status);
});

it("needs no prompt once one is picked", () => {
  render(<Editor capabilities={{ prompts: {} }} />);
  expect(screen.getByRole("status", { name: `${URI_CHECK} input` })).toHaveTextContent("none");
});
