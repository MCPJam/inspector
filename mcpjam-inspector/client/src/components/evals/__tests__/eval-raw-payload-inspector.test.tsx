import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TraceEnvelope } from "../trace-viewer-adapter";
import { EvalRawPayloadInspector } from "../eval-raw-payload-inspector";

vi.mock("../trace-raw-view", () => ({
  TraceRawView: ({ preserveFullPayload }: { preserveFullPayload?: boolean }) => (
    <div data-testid="full-payload-view">{String(preserveFullPayload)}</div>
  ),
}));
vi.mock("@/components/ui/json-editor", () => ({
  JsonEditor: ({ value }: { value: unknown }) => <pre>{JSON.stringify(value)}</pre>,
}));

describe("EvalRawPayloadInspector", () => {
  it("searches full keys and values and keeps full payload rendering enabled", () => {
    const trace: TraceEnvelope = {
      deep: { nested: { payload: "needle" } },
      matchKey: "needle-key",
      largeValue: "z".repeat(2000),
    };
    render(<EvalRawPayloadInspector trace={trace} />);

    expect(screen.getByTestId("full-payload-view")).toHaveTextContent("true");
    fireEvent.change(screen.getByRole("textbox", { name: "Search full payload" }), {
      target: { value: "needle" },
    });
    expect(screen.getByText(/of 2/)).toBeInTheDocument();
    expect(screen.getAllByTestId("raw-payload-match")).toHaveLength(2);
  });

  it("resets match navigation when query or payload changes", () => {
    const first: TraceEnvelope = { text: "needle needle" };
    const { rerender } = render(<EvalRawPayloadInspector trace={first} />);
    const input = screen.getByRole("textbox", { name: "Search full payload" });
    fireEvent.change(input, { target: { value: "needle" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByText("2 of 2")).toBeInTheDocument();

    const second: TraceEnvelope = { text: "needle needle needle" };
    rerender(<EvalRawPayloadInspector trace={second} />);
    expect(screen.getByText("1 of 3")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "text" } });
    expect(screen.getByText("1 of 1")).toBeInTheDocument();
  });
});
