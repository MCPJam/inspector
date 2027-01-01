import { useState } from "react";

/**
 * A panel's `minSize` that rises only once the group's layout has an entry
 * for each panel it renders.
 *
 * react-resizable-panels re-checks a panel's constraints when they change and
 * resizes it to a raised floor, against the group's layout as it stood. In
 * the commit where a sibling panel unmounts, that layout still has the
 * sibling's entry, so the resize walks one entry past the panels it has and
 * throws "Panel data not found for index N". The group fixes its layout at
 * the end of that commit and reports it through `onLayout`, so the floor
 * waits for that report. Until then it is 0, which never resizes anything.
 */
export function usePanelFloor(
  floor: number,
  panelCount: number,
): { floor: number; onLayout: (layout: number[]) => void } {
  const [laidOut, setLaidOut] = useState(0);
  return {
    floor: laidOut === panelCount ? floor : 0,
    onLayout: (layout) => setLaidOut(layout.length),
  };
}
