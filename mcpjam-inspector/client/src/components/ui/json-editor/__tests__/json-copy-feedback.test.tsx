import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, vi } from "vitest";
import { copyToClipboard } from "@/lib/clipboard";
import { itWithClock } from "@/test/clock";
import { JsonHighlighter } from "../json-highlighter";
import { TruncatableString } from "../truncatable-string";

vi.mock("@/lib/clipboard", () => ({
  copyToClipboard: vi.fn().mockResolvedValue(true),
}));

const value = "sample value";

describe.each([
  {
    name: "CopyableValue",
    element: <JsonHighlighter content={JSON.stringify(value)} />,
  },
  {
    name: "TruncatableString",
    element: (
      <TruncatableString
        value={value}
        displayValue={JSON.stringify(value)}
        maxLength={6}
      />
    ),
  },
])("$name copy feedback", ({ element }) => {
  async function clickCopy() {
    const button = screen.getByRole("button");
    await act(async () => {
      fireEvent.click(button);
    });
    expect(copyToClipboard).toHaveBeenLastCalledWith(value);
    expect(button.querySelector(".lucide-check")).toBeInTheDocument();
    return button;
  }

  itWithClock("clears the pending copy timer on unmount", async ({ advance }) => {
    const { unmount } = render(element);
    await clickCopy();
    await act(() => advance(0));
    expect(vi.getTimerCount()).toBe(1);

    unmount();

    expect(vi.getTimerCount()).toBe(0);
  });

  itWithClock("shows the copied indicator for 1.5 seconds", async ({ advance }) => {
    render(element);
    const button = await clickCopy();

    await act(() => advance(1499));
    expect(button.querySelector(".lucide-check")).toBeInTheDocument();

    await act(() => advance(1));
    expect(button.querySelector(".lucide-copy")).toBeInTheDocument();
  });
});
