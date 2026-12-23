import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { usePanelFloor } from "../use-panel-floor";

// Node resolves the library's server build, whose layout effects never run,
// so no layout exists to go stale. The browser build is the one people run.
const { browserBuild } = vi.hoisted(() => ({
  browserBuild: new URL(
    "../../../../../../node_modules/react-resizable-panels/dist/react-resizable-panels.browser.development.js",
    import.meta.url,
  ).pathname,
}));
vi.mock("react-resizable-panels", () => import(/* @vite-ignore */ browserBuild));

/**
 * The Playground's row: Sessions, chat, the browser, the side panel. Closing
 * the browser raises chat's floor in the same render, which is what "New
 * chat" does: the new conversation has no browser open yet.
 */
function Row({ showBrowser, deferFloor }: { showBrowser: boolean; deferFloor: boolean }) {
  const wanted = showBrowser ? 15 : 40;
  const deferred = usePanelFloor(wanted, showBrowser ? 4 : 3);
  return (
    <ResizablePanelGroup direction="horizontal" onLayout={deferred.onLayout}>
      <ResizablePanel id="left" order={1} defaultSize={20} minSize={15} maxSize={35}>
        left
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id="center" order={2} minSize={deferFloor ? deferred.floor : wanted}>
        chat
      </ResizablePanel>
      {showBrowser ? (
        <>
          <ResizableHandle />
          <ResizablePanel id="browser" order={3} defaultSize={45} minSize={30} maxSize={70}>
            browser
          </ResizablePanel>
        </>
      ) : null}
      <ResizableHandle />
      <ResizablePanel id="right" order={4} defaultSize={20} minSize={4} maxSize={50}>
        right
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

describe("chat's floor beside the browser panel", () => {
  it("throws when it rises in the commit the browser leaves", () => {
    const { rerender } = render(<Row showBrowser deferFloor={false} />);
    expect(() => rerender(<Row showBrowser={false} deferFloor={false} />)).toThrow(
      /Panel data not found for index 3/,
    );
  });

  it("closes the browser cleanly when the floor waits for the group's layout", () => {
    const { rerender, getByText } = render(<Row showBrowser deferFloor />);
    rerender(<Row showBrowser={false} deferFloor />);
    expect(getByText("chat")).toBeTruthy();
    rerender(<Row showBrowser deferFloor />);
    expect(getByText("browser")).toBeTruthy();
  });
});
