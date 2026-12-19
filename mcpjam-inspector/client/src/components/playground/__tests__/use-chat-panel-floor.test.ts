import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useChatPanelFloor } from "../use-chat-panel-floor";

type Props = Parameters<typeof useChatPanelFloor>[0];

function floor(initialProps: Props) {
  return renderHook((props: Props) => useChatPanelFloor(props), {
    initialProps,
  });
}

describe("the chat panel's floor", () => {
  it("rises only once the panel group has laid itself out without the browser", () => {
    const view = floor({
      showBrowser: true,
      browserExpanded: false,
      panelCount: 4,
    });
    expect(view.result.current.minSize).toBe(15);
    view.rerender({
      showBrowser: false,
      browserExpanded: false,
      panelCount: 3,
    });
    // The group still holds the browser's size: a raise now would throw.
    expect(view.result.current.minSize).toBe(0);
    act(() => view.result.current.onLayout([20, 75, 5]));
    expect(view.result.current.minSize).toBe(40);
  });

  it("drops in the same render the browser opens, so it opens at the size it asks for", () => {
    const view = floor({
      showBrowser: false,
      browserExpanded: false,
      panelCount: 3,
    });
    expect(view.result.current.minSize).toBe(40);
    view.rerender({ showBrowser: true, browserExpanded: false, panelCount: 4 });
    expect(view.result.current.minSize).toBe(15);
  });

  it("is zero while the browser fills the space", () => {
    const view = floor({
      showBrowser: true,
      browserExpanded: true,
      panelCount: 4,
    });
    expect(view.result.current.minSize).toBe(0);
  });
});
