import { useCallback, useRef } from "react";

/**
 * Fires `onShow` when it mounts and `onHide` when it unmounts. A ref callback
 * with cleanup ties analytics to what is on screen without an effect.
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
    return () => latest.current.onHide?.();
  }, []);
  return <span hidden ref={ref} />;
}
