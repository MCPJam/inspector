import { useState } from "react";

/**
 * The chat panel's minimum size, as a percentage of the Playground, and the
 * panel group's `onLayout`.
 *
 * The floor drops to 15 once a browser is beside the chat. 40% for chat and
 * 60% for the browser do not both fit, and the panel group answers an
 * impossible set of constraints by ignoring the sizes it was given, so the
 * browser opened at whatever was left rather than at the size it asked for.
 *
 * It is zero while the browser is expanded, and the reason is arithmetic: the
 * browser panel asks for 100 and the group enforces every panel's minimum, so
 * a floor of 15 left the browser clamped to 85. With chat hidden by CSS rather
 * than unmounted, that 15% was an unusable gap beside a browser that was
 * supposed to fill the space.
 *
 * A raised floor waits until the panel group has laid itself out without the
 * browser. The group drops a removed panel at once but recomputes its layout
 * a render later, so a chat panel that had to grow in that same render was
 * sized against a layout still holding the browser, and the group threw
 * "Panel data not found for index 3". Switching between two web clients does
 * exactly that: the browser panel closes for a render, and the chat's floor
 * rises from 15 to 40. Until then the floor is zero: lowering one never
 * resizes the panel.
 *
 * `panelCount` is how many panels the group renders now.
 */
export function useChatPanelFloor({
  showBrowser,
  browserExpanded,
  panelCount,
}: {
  showBrowser: boolean;
  browserExpanded: boolean;
  panelCount: number;
}): { minSize: number; onLayout: (layout: number[]) => void } {
  const [laidOut, setLaidOut] = useState(panelCount);
  const browserLeaving = !showBrowser && laidOut > panelCount;
  const minSize =
    browserLeaving || (showBrowser && browserExpanded)
      ? 0
      : showBrowser
        ? 15
        : 40;
  return { minSize, onLayout: (layout) => setLaidOut(layout.length) };
}
