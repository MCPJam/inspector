import type { ComponentProps } from "react";
import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { createConnectedServer, createHttpServerConfig } from "@/test/factories";
import type { ConformanceProbes } from "@/hooks/use-conformance-probes";
import type {
  ConformanceSelection,
  ProtocolVersionPin,
} from "@/hooks/use-conformance-run";
import { ConformanceChecksEditor } from "../ConformanceChecksEditor";
import type { ConformanceCheckPicker } from "../ConformanceCheckPicker";

type PickerProps = ComponentProps<typeof ConformanceCheckPicker>;

vi.mock("../ConformanceCheckPicker", () => ({
  ConformanceCheckPicker: (props: PickerProps) => {
    const selected =
      props.selection.protocol === undefined ||
      props.selection.protocol.includes("prompt-image-data-base64");
    return (
      <div>
        <button
          onClick={() =>
            props.onChange({
              ...props.selection,
              protocol: selected ? [] : ["prompt-image-data-base64"],
            })
          }
        >
          Toggle prompt check
        </button>
        {props.renderCheckExtra?.(
          "protocol",
          "prompt-image-data-base64",
          () => selected,
          () => "Prompt Image",
          true,
        )}
      </div>
    );
  },
}));

vi.mock("../ConformanceProbeField", () => ({
  useProbeTools: () => ({ status: "ready", tools: [], truncated: false }),
  ProbeCheckExtra: () => null,
}));

vi.mock("@/lib/apis/mcp-prompts-api", () => ({
  listPromptsForConformancePicker: vi
    .fn()
    .mockResolvedValue([{ name: "hello-prompt" }]),
}));

function Editor() {
  const [server, setServer] = useState(() =>
    createConnectedServer({
      name: "server",
      config: createHttpServerConfig("http://localhost:8787/mcp"),
    }),
  );
  const [selection, setSelection] = useState<ConformanceSelection>({});
  const [probes, setProbes] = useState<ConformanceProbes>({
    promptOverrides: {
      "prompt-image-data-base64": { promptName: "hello-prompt" },
    },
  });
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

  const argumentsField = await screen.findByRole("textbox", {
    name: "Arguments (JSON)",
  });
  fireEvent.change(argumentsField, { target: { value: "not-json" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Run" })).toBeDisabled());

  await user.click(screen.getByRole("button", { name: "Toggle connection" }));
  await user.click(screen.getByRole("button", { name: "Toggle connection" }));

  await waitFor(() => expect(screen.getByRole("button", { name: "Run" })).toBeEnabled());
});

it("does not block Run when invalid prompt arguments belong to a deselected check", async () => {
  const user = userEvent.setup();
  render(<Editor />);

  const argumentsField = await screen.findByRole("textbox", {
    name: "Arguments (JSON)",
  });
  fireEvent.change(argumentsField, { target: { value: "not-json" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Run" })).toBeDisabled());

  await user.click(screen.getByRole("button", { name: "Toggle prompt check" }));

  await waitFor(() => expect(screen.getByRole("button", { name: "Run" })).toBeEnabled());
});
