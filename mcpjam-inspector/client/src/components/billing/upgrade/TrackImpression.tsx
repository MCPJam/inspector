import { useCallback, useRef } from "react";

/**
 * Fires `onShow` when it mounts and `onHide` once, when it unmounts or the tab
 * closes or navigates away (`pagehide`, which unmount never sees). A ref
 * callback with cleanup ties analytics to what is on screen without an effect.
 */
export function TrackImpression(props: {
  onShow: () => void;
  onHide?: () => void;
}) {
  const latest = useRef(props);
  latest.current = props;
  const ref = useCallback((node: HTMLSpanElement | null) => {
    if (!node) return;
    latest.current.onShow();
    const controller = new AbortController();
    const hide = () => {
      if (!controller.signal.aborted) latest.current.onHide?.();
      controller.abort();
    };
    window.addEventListener("pagehide", hide, controller);
    return hide;
  }, []);
  return <span hidden ref={ref} />;
}
