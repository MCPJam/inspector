import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ProbeTools } from "../ConformanceProbeField";
import { InsufficientScopeField } from "../InsufficientScopeField";

const tools: ProbeTools = {
  status: "ready",
  tools: [
    {
      name: "cancel_order",
      readOnly: false,
      destructive: true,
      hasOutputSchema: false,
    },
  ],
};

describe("InsufficientScopeField", () => {
  it("says what the check needs while nothing is set", () => {
    render(
      <InsufficientScopeField
        tools={tools}
        probe={undefined}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText("Tool that needs the scope")).toBeTruthy();
    expect(
      screen.getByText("Pick a tool and a scope to leave out to run this check."),
    ).toBeTruthy();
    expect(screen.getByLabelText("Scope to leave out")).toBeTruthy();
  });

  it("keeps the picked tool when the scope is typed", () => {
    const onChange = vi.fn();
    render(
      <InsufficientScopeField
        tools={tools}
        probe={{ toolName: "cancel_order", arguments: { order_id: "ord_1" } }}
        onChange={onChange}
      />,
    );
    fireEvent.change(screen.getByLabelText("Scope to leave out"), {
      target: { value: "orders:write" },
    });
    expect(onChange).toHaveBeenLastCalledWith({
      toolName: "cancel_order",
      arguments: { order_id: "ord_1" },
      scope: "orders:write",
    });
  });

  it("keeps a typed scope with no tool yet, and clears when both are empty", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <InsufficientScopeField
        tools={tools}
        probe={undefined}
        onChange={onChange}
      />,
    );
    const scope = screen.getByLabelText("Scope to leave out");
    fireEvent.change(scope, { target: { value: "orders:write" } });
    expect(onChange).toHaveBeenLastCalledWith({
      toolName: "",
      scope: "orders:write",
    });

    rerender(
      <InsufficientScopeField
        tools={tools}
        probe={{ toolName: "", scope: "orders:write" }}
        onChange={onChange}
      />,
    );
    fireEvent.change(scope, { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it("reports a tool argument that does not parse", () => {
    const onValidChange = vi.fn();
    const schema = {
      type: "object",
      properties: { filter: { type: "object" } },
    };
    render(
      <InsufficientScopeField
        tools={{
          status: "ready",
          tools: [
            {
              name: "cancel_order",
              readOnly: false,
              destructive: true,
              hasOutputSchema: false,
              inputSchema: schema,
              argProperties: schema.properties,
            },
          ],
        }}
        probe={{ toolName: "cancel_order", scope: "orders:write" }}
        onChange={vi.fn()}
        onValidChange={onValidChange}
      />,
    );
    const box = screen.getByPlaceholderText("Enter object as JSON");
    fireEvent.change(box, { target: { value: "{" } });
    expect(onValidChange).toHaveBeenLastCalledWith(false);
    fireEvent.change(box, { target: { value: '{"a":1}' } });
    expect(onValidChange).toHaveBeenLastCalledWith(true);
  });
});
