import { useCallback, useRef } from "react";

/**
 * Fires `onShow` on mount and `onHide` once, on unmount or `pagehide` (a closed
 * tab never unmounts). A ref callback with cleanup avoids an effect.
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
