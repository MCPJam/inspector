import type { ComponentProps } from "react";
import { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  createConnectedServer,
  createHttpServerConfig,
} from "@/test/factories";
import type { ConformanceProbes } from "@/hooks/use-conformance-probes";
import type { ConformanceSelection } from "@/hooks/use-conformance-run";
import { ConformanceChecksEditor } from "../ConformanceChecksEditor";
import type { ConformanceCheckPicker } from "../ConformanceCheckPicker";
import type { ProbeTools } from "../ConformanceProbeField";
import { UiToolResultField } from "../UiToolResultField";

type PickerProps = ComponentProps<typeof ConformanceCheckPicker>;
const CHECK = "ui-tool-result-content-present";
const OTHER = "ui-tool-metadata-valid";

const tools: ProbeTools = {
  status: "ready",
  tools: [
    {
      name: "show_chart",
      readOnly: true,
      destructive: false,
      hasOutputSchema: false,
      linksUi: true,
    },
    {
      name: "plain_text",
      readOnly: true,
      destructive: false,
      hasOutputSchema: false,
    },
  ],
};

// The picker is a stand-in: one row per Apps check, with what the editor
// gives it for that row.
vi.mock("../ConformanceCheckPicker", () => ({
  ConformanceCheckPicker: (props: PickerProps) =>
    [CHECK, OTHER].map((id) => (
      <section key={id} aria-label={id}>
        <output aria-label={`${id} input`}>
          {props.checkInputStatus?.("apps", id) ?? "none"}
        </output>
        {props.renderCheckExtra?.(
          "apps",
          id,
          () => true,
          () => "UI Tool Result Has Content",
          true,
        )}
      </section>
    )),
}));

vi.mock("../ConformanceProbeField", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ConformanceProbeField")>()),
  useProbeTools: () => tools,
}));

function Editor({
  initial = {},
  selection = {},
  onProbes,
}: {
  initial?: ConformanceProbes;
  selection?: ConformanceSelection;
  onProbes?: (probes: ConformanceProbes) => void;
}) {
  const [probes, setProbes] = useState<ConformanceProbes>(initial);
  const [valid, setValid] = useState(true);
  return (
    <>
      <ConformanceChecksEditor
        server={createConnectedServer({
          name: "server",
          config: createHttpServerConfig("http://localhost:8787/mcp"),
        })}
        versionPin="2025-11-25"
        selection={selection}
        onChange={vi.fn()}
        probes={probes}
        onProbesChange={(next) => {
          setProbes(next);
          onProbes?.(next);
        }}
        onValidChange={setValid}
      />
      <button disabled={!valid}>Run</button>
    </>
  );
}

describe("UiToolResultField", () => {
  it("says what the check needs while no tool is set", () => {
    render(
      <UiToolResultField
        tools={tools}
        probe={undefined}
        onChange={vi.fn()}
        onValidChange={vi.fn()}
      />,
    );
    expect(screen.getByText("UI tool to call")).toBeTruthy();
    expect(
      screen.getByText("Without a tool, this check is skipped."),
    ).toBeTruthy();
  });

  it("offers only the tools that show a UI", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <UiToolResultField
        tools={tools}
        probe={undefined}
        checkTitle="UI Tool Result Has Content"
        onChange={onChange}
        onValidChange={vi.fn()}
      />,
    );
    await user.click(
      screen.getByRole("combobox", {
        name: "UI tool to call for UI Tool Result Has Content",
      }),
    );
    expect(screen.queryByRole("option", { name: /plain_text/ })).toBeNull();
    await user.click(screen.getByRole("option", { name: /show_chart/ }));
    expect(onChange).toHaveBeenLastCalledWith({ toolName: "show_chart" });
  });

  it("says when the saved tool no longer shows a UI", () => {
    render(
      <UiToolResultField
        tools={tools}
        probe={{ toolName: "plain_text" }}
        onChange={vi.fn()}
        onValidChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "plain_text no longer shows a UI, so this check cannot run. Pick another tool.",
    );
  });
});

describe("the Apps tool field in the checks editor", () => {
  it("shows the field under its own check only, and saves the pick as uiToolResultProbe", async () => {
    const user = userEvent.setup();
    const onProbes = vi.fn();
    render(<Editor onProbes={onProbes} />);

    const row = within(screen.getByRole("region", { name: CHECK }));
    expect(
      within(screen.getByRole("region", { name: OTHER })).queryByRole(
        "combobox",
      ),
    ).toBeNull();
    expect(row.getByLabelText(`${CHECK} input`)).toHaveTextContent("missing");
    expect(
      screen.getByLabelText(`${OTHER} input`),
    ).toHaveTextContent("none");

    await user.click(row.getByRole("combobox"));
    await user.click(screen.getByRole("option", { name: /show_chart/ }));

    expect(onProbes).toHaveBeenLastCalledWith({
      uiToolResultProbe: { toolName: "show_chart" },
    });
    expect(row.getByLabelText(`${CHECK} input`)).toHaveTextContent("set");
  });

  it("clears the saved pick when the tool is set back to Not set", async () => {
    const user = userEvent.setup();
    const onProbes = vi.fn();
    render(
      <Editor
        initial={{ uiToolResultProbe: { toolName: "show_chart" } }}
        onProbes={onProbes}
      />,
    );

    const row = within(screen.getByRole("region", { name: CHECK }));
    await user.click(row.getByRole("combobox"));
    await user.click(screen.getByRole("option", { name: "Not set" }));

    expect(onProbes).toHaveBeenLastCalledWith({});
    expect(row.getByLabelText(`${CHECK} input`)).toHaveTextContent("missing");
  });
});
