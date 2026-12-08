import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  CHROME_PANEL_RADIUS,
  CHROME_PANEL_TOP,
  useChromePanelFrameRef,
} from "../app-chrome-frame";

function Panel({ rounded }: { rounded: boolean }) {
  return (
    <div>
      <div ref={useChromePanelFrameRef(rounded)} />
    </div>
  );
}

const root = () => document.documentElement.style;

it("publishes the panel frame while mounted and clears it on unmount", () => {
  const view = render(<Panel rounded />);
  expect(root().getPropertyValue(CHROME_PANEL_TOP)).toBe("0px");
  expect(root().getPropertyValue(CHROME_PANEL_RADIUS)).toBe("1rem");
  view.rerender(<Panel rounded={false} />);
  expect(root().getPropertyValue(CHROME_PANEL_RADIUS)).toBe("0px");
  view.unmount();
  expect(root().getPropertyValue(CHROME_PANEL_TOP)).toBe("");
});
