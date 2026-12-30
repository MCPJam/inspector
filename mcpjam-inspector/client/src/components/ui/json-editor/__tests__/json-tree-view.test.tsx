import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, fireEvent } from "@testing-library/react";
import { itWithClock } from "@/test/clock";
import { JsonTreeView } from "../json-tree-view";
import { copyToClipboard } from "@/lib/clipboard";

vi.mock("@/lib/clipboard", () => ({
  copyToClipboard: vi.fn(async () => true),
}));

function deeplyNested(levels: number): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let cursor = root;
  for (let i = 0; i < levels; i++) {
    const next: Record<string, unknown> = {};
    cursor.a = next;
    cursor = next;
  }
  return root;
}

function copyButtons(container: HTMLElement) {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label^="Copy "]',
    ),
  );
}

describe("JsonTreeView", () => {
  beforeEach(() => {
    vi.mocked(copyToClipboard).mockClear();
  });

  it("names object and array controls and reports expansion changes", () => {
    const { getByRole } = render(
      <JsonTreeView value={{ trips: [{ id: 1 }] }} defaultExpandDepth={4} />,
    );
    for (const path of ["root.trips.0", "root.trips", "root"]) {
      const name = "Toggle " + path;
      fireEvent.click(getByRole("button", { name, expanded: true }));
      fireEvent.click(getByRole("button", { name, expanded: false }));
      expect(getByRole("button", { name, expanded: true })).toBeVisible();
    }
  });

  it("toggles dotted keys independently of nested keys", () => {
    const value = { "a.b": [1], a: { b: { c: 2 } } };
    const { getByRole } = render(
      <JsonTreeView value={value} defaultExpandDepth={2} />,
    );
    const literal = getByRole("button", { name: 'Toggle root["a.b"]' });
    const nested = getByRole("button", { name: "Toggle root.a.b" });
    expect(literal).toHaveAttribute("aria-expanded", "true");
    expect(nested).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(nested);
    fireEvent.click(literal);
    expect(literal).toHaveAttribute("aria-expanded", "false");
    expect(nested).toHaveAttribute("aria-expanded", "true");
  });

  it("escapes displayed keys without changing copied values", () => {
    const value = { 'a"b': { "c\\d": [{ 'e"\\f': 'raw"\\text' }] } };
    const { getByText, getByRole } = render(
      <JsonTreeView value={value} defaultExpandDepth={5} />,
    );
    for (const key of ['a"b', "c\\d", 'e"\\f']) {
      expect(getByText(JSON.stringify(key))).toBeVisible();
    }
    fireEvent.click(getByRole("button", { name: 'Copy root.a"b.c\\d.0.e"\\f' }));
    expect(copyToClipboard).toHaveBeenCalledWith('raw"\\text');
    fireEvent.click(getByRole("button", { name: "Copy root" }));
    expect(copyToClipboard).toHaveBeenCalledWith(JSON.stringify(value, null, 2));
  });

  it("honors defaultExpandDepth on the first paint (INSPECTOR-CLIENT-232)", () => {
    const { container } = render(
      <JsonTreeView value={deeplyNested(50_000)} defaultExpandDepth={2} />,
    );

    // Root, its child, and the collapsed boundary node — nothing below. Seeding
    // the collapse state in a post-render effect instead paints all 50k levels
    // once before collapsing them, which exhausts the renderer's heap.
    expect(container.querySelectorAll(".json-collapse-toggle")).toHaveLength(3);
  });

  it("renders a collapsed deeply nested node without serializing its subtree (INSPECTOR-CLIENT-232)", () => {
    const root = deeplyNested(50_000);

    // A collapsed node still renders a copy button for its subtree. Serializing
    // that subtree eagerly at render throws RangeError: Maximum call stack size
    // exceeded on this value, so the button's value must stay a thunk.
    expect(() =>
      render(<JsonTreeView value={root} collapsedPaths={new Set(["root"])} />),
    ).not.toThrow();
  });

  it("serializes the subtree when the copy button is actually clicked", async () => {
    const onCopy = vi.fn();
    const value = { a: 1, b: { c: 2 } };
    const { container } = render(
      <JsonTreeView value={value} onCopy={onCopy} />,
    );

    // Deferring serialization must not lose it: the first copy button is the
    // root object's, and it still yields the whole subtree.
    fireEvent.click(copyButtons(container)[0]);

    const expected = JSON.stringify(value, null, 2);
    expect(copyToClipboard).toHaveBeenCalledWith(expected);
    await vi.waitFor(() => expect(onCopy).toHaveBeenCalledWith(expected));
  });

  itWithClock("clears the copy feedback timer on unmount", async ({ advance }) => {
    const { container, unmount } = render(<JsonTreeView value="text" />);
    const copy = copyButtons(container)[0];
    const baseline = vi.getTimerCount();
    await act(async () => fireEvent.click(copy));
    expect(vi.getTimerCount()).toBe(baseline + 1);
    await act(() => advance(1500));
    expect(vi.getTimerCount()).toBe(baseline);

    await act(async () => fireEvent.click(copy));
    expect(vi.getTimerCount()).toBe(baseline + 1);
    unmount();
    expect(vi.getTimerCount()).toBe(baseline);
  });

  it("skips the copy when the subtree cannot be serialized", () => {
    const onCopy = vi.fn();
    // JSON.stringify throws on a BigInt.
    const { container } = render(
      <JsonTreeView value={{ n: 1n }} onCopy={onCopy} />,
    );

    expect(() => fireEvent.click(copyButtons(container)[0])).not.toThrow();
    expect(copyToClipboard).not.toHaveBeenCalled();
    expect(onCopy).not.toHaveBeenCalled();
  });

  it("copies literal text for null and empty containers", () => {
    const { container } = render(
      <JsonTreeView value={{ a: null, b: {}, c: [] }} />,
    );

    copyButtons(container).forEach((button) => fireEvent.click(button));

    const copied = vi.mocked(copyToClipboard).mock.calls.map(([arg]) => arg);
    expect(copied).toContain("null");
    expect(copied).toContain("{}");
    expect(copied).toContain("[]");
    // Never hands the clipboard a non-string.
    expect(copied.every((arg) => typeof arg === "string")).toBe(true);
  });
});
