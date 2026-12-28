import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EvalRawPayloadInspector } from "../eval-raw-payload-inspector";

const clipboard = vi.hoisted(() => ({
  copyToClipboard: vi.fn(async (_value: string) => true),
}));

vi.mock("@/lib/clipboard", () => clipboard);
vi.mock("@/components/ui/json-editor", () => ({
  JsonEditor: ({
    value,
    showLineNumbers,
    collapsible,
    defaultExpandDepth,
    wrapLongLinesInView,
    searchMatches,
  }: {
    value: unknown;
    showLineNumbers?: boolean;
    collapsible?: boolean;
    defaultExpandDepth?: number;
    wrapLongLinesInView?: boolean;
    searchMatches?: Array<{
      start: number;
      end: number;
      index: number;
      active: boolean;
    }>;
  }) => (
    <div
      data-testid="key-value-editor"
      data-line-numbers={String(showLineNumbers)}
      data-collapsible={String(collapsible)}
      data-expand-depth={String(defaultExpandDepth)}
      data-wrap-long-lines={String(wrapLongLinesInView)}
    >
      {JSON.stringify(value)}
      {searchMatches?.map(({ start, end, index, active }) => (
        <mark
          key={index}
          data-match-start={start}
          data-match-end={end}
          data-match-index={index}
          data-active={String(active)}
        />
      ))}
    </div>
  ),
}));

describe("EvalRawPayloadInspector", () => {
  const payload = {
    needle: "needle",
    nested: { value: "needle" },
  };

  it("defaults to a top-level key rail and copies one selected value", () => {
    render(<EvalRawPayloadInspector trace={payload} />);

    expect(screen.getByRole("tab", { name: "Key inspector" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getAllByRole("tab").slice(0, 2).map((tab) => tab.textContent)).toEqual([
      "Key inspector",
      "Full payload",
    ]);
    expect(screen.queryByRole("textbox", { name: "Search full payload" })).toBeNull();
    expect(screen.getByRole("heading", { name: "needle" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy value for needle" })).toBeInTheDocument();
    expect(screen.getByTestId("key-value-editor")).toHaveAttribute(
      "data-line-numbers",
      "false",
    );
    expect(screen.getByTestId("key-value-editor")).toHaveAttribute(
      "data-collapsible",
      "false",
    );
    expect(screen.getByTestId("key-value-editor")).toHaveAttribute(
      "data-wrap-long-lines",
      "true",
    );
    const keyRail = screen.getByRole("tablist", { name: "Top-level payload keys" });
    expect(keyRail).toHaveClass("gap-[3px]");
    expect(keyRail.parentElement).toHaveClass("sm:grid", "sm:grid-cols-[minmax(105px,.38fr)_minmax(0,1fr)]");
    expect(keyRail).not.toHaveClass("sm:w-52");
    expect(screen.getByRole("tab", { name: "needle" })).toHaveClass("h-8", "flex-none");

    fireEvent.mouseDown(screen.getByRole("tab", { name: "nested" }));
    expect(screen.getByRole("heading", { name: "nested" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy value for nested" }));
    expect(clipboard.copyToClipboard).toHaveBeenCalledWith(
      JSON.stringify(payload.nested, null, 2),
    );
  });

  it("highlights every full-document match and navigates/reset safely", () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    const { rerender } = render(<EvalRawPayloadInspector trace={payload} />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Full payload" }));

    const search = screen.getByRole("textbox", { name: "Search full payload" });
    expect(search).toHaveClass("h-9");
    scrollIntoView.mockClear();
    fireEvent.change(search, { target: { value: "needle" } });
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    const matches = () => screen.getByTestId("key-value-editor").querySelectorAll("[data-match-index]");
    expect(matches()).toHaveLength(3);
    expect(screen.getByText("1 of 3")).toBeInTheDocument();
    expect(Array.from(matches()).filter((match) =>
      match.getAttribute("data-active") === "true",
    )).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Next match" }));
    expect(screen.getByText("2 of 3")).toBeInTheDocument();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    fireEvent.keyDown(search, { key: "Enter", shiftKey: true });
    expect(screen.getByText("1 of 3")).toBeInTheDocument();
    fireEvent.keyDown(search, { key: "Enter" });
    expect(screen.getByText("2 of 3")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(search).toHaveValue("");
    expect(matches()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Copy full payload" }));
    expect(clipboard.copyToClipboard).toHaveBeenCalledWith(
      JSON.stringify(payload, null, 2),
    );

    fireEvent.change(search, { target: { value: "needle" } });
    fireEvent.click(screen.getByRole("button", { name: "Next match" }));
    expect(screen.getByText("2 of 3")).toBeInTheDocument();
    rerender(<EvalRawPayloadInspector trace={{ value: "needle" }} />);
    expect(screen.getByRole("textbox", { name: "Search full payload" })).toHaveValue("");
    expect(screen.getByTestId("key-value-editor").querySelectorAll("[data-match-index]")).toHaveLength(0);
  });

  it("preserves case-insensitive literal match offsets after expanding Unicode", () => {
    const payload = { value: "🧪İNeedle a+b aaab" };
    const source = JSON.stringify(payload, null, 2);
    render(<EvalRawPayloadInspector trace={payload} />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Full payload" }));

    const search = screen.getByRole("textbox", { name: "Search full payload" });
    fireEvent.change(search, { target: { value: "nEeDlE" } });
    let match = screen
      .getByTestId("key-value-editor")
      .querySelector("[data-match-index='0']");
    const needleStart = source.indexOf("Needle");
    expect(match).toHaveAttribute("data-match-start", String(needleStart));
    expect(match).toHaveAttribute(
      "data-match-end",
      String(needleStart + "Needle".length),
    );

    fireEvent.change(search, { target: { value: "a+b" } });
    const literalMatches = screen
      .getByTestId("key-value-editor")
      .querySelectorAll("[data-match-index]");
    const literalStart = source.indexOf("a+b");
    expect(literalMatches).toHaveLength(1);
    match = literalMatches[0];
    expect(match).toHaveAttribute("data-match-start", String(literalStart));
    expect(match).toHaveAttribute(
      "data-match-end",
      String(literalStart + "a+b".length),
    );
  });

  it("wraps long full-payload lines while preserving line numbers", () => {
    const longValue = "long-value-".repeat(20);
    render(<EvalRawPayloadInspector trace={{ message: longValue }} />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Full payload" }));

    const editor = screen.getByTestId("key-value-editor");
    expect(editor).toHaveAttribute("data-line-numbers", "true");
    expect(editor).toHaveAttribute("data-wrap-long-lines", "true");
    expect(editor).toHaveTextContent(longValue);
  });

  it("resets key selection when the stored payload changes", () => {
    const { rerender } = render(
      <EvalRawPayloadInspector trace={{ first: 1, second: { value: 2 } }} />,
    );
    fireEvent.mouseDown(screen.getByRole("tab", { name: "second" }));
    expect(screen.getByRole("tab", { name: "second" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    rerender(<EvalRawPayloadInspector trace={{ only: 3 }} />);
    expect(screen.getByRole("tab", { name: "only" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("heading", { name: "only" })).toBeInTheDocument();
  });
});
