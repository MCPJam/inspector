import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FormattedValue } from "../formatted-value";

function mockClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

function clickJsonCopy(container: HTMLElement) {
  const button = container
    .querySelector("button .lucide-copy")
    ?.closest("button");
  if (!button) {
    throw new Error("JsonEditor copy button was not rendered");
  }
  fireEvent.click(button);
}

describe("FormattedValue", () => {
  it("copies complete typed JSON, including primitives and nested values", async () => {
    const longValue = "nested-value-".repeat(100);
    const value = {
      nullValue: null,
      falseValue: false,
      numberValue: 1,
      stringValue: "1",
      arrayValue: [null, false, 0, "0", { nested: longValue }],
    };
    const writeText = mockClipboard();
    const { container } = render(<FormattedValue kind="json" value={value} />);

    expect(screen.getByText('"stringValue"')).toBeInTheDocument();
    expect(screen.getByText('"numberValue"')).toBeInTheDocument();
    expect(screen.getByText('"1"')).toBeInTheDocument();
    expect(screen.getByText("1")).toBeInTheDocument();
    expect(document.body.textContent).toContain(longValue);

    clickJsonCopy(container);
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(JSON.stringify(value, null, 2)),
    );
  });

  it.each([
    ["null", null],
    ["false", false],
    ["number zero", 0],
    ["string zero", "0"],
    ["array", [null, false, 0, "0"]],
  ])("copies top-level %s as its original JSON type", async (_label, value) => {
    const writeText = mockClipboard();
    const { container } = render(<FormattedValue kind="json" value={value} />);

    clickJsonCopy(container);
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(JSON.stringify(value, null, 2)),
    );
  });

  it("copies raw text exactly without parsing JSON-looking strings", async () => {
    const code = 'const result = { value: "1" };';
    const writeText = mockClipboard();
    render(
      <FormattedValue kind="text" value={code} copyLabel="Copy code output" />,
    );

    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === "CODE" && element.textContent === code,
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy code output" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(code));
  });

  it("allows raw output styling, wrapping, and viewport overrides", () => {
    const text = "first line\nsecond line";
    render(
      <FormattedValue
        kind="text"
        value={text}
        copyLabel="Copy output"
        codeClassName="font-code"
        preClassName="whitespace-pre-wrap break-words"
        maxHeight="14rem"
      />,
    );

    const code = screen.getByText(
      (_, element) =>
        element?.tagName === "CODE" && element.textContent === text,
    );
    const pre = code.closest("pre");
    expect(code).toHaveClass("font-code");
    expect(pre).toHaveClass("whitespace-pre-wrap", "break-words");
    expect(pre).toHaveStyle({ maxHeight: "14rem" });
  });
});
