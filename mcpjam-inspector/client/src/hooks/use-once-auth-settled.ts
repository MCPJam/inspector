import { useEffect, useEffectEvent, useRef } from "react";

/** Run `work` once AuthKit has loaded: its `getAccessToken` rejects before. */
export function useOnceAuthSettled(isAuthLoading: boolean, work: () => void) {
  const done = useRef(false);
  const run = useEffectEvent(work);
  useEffect(() => {
    if (isAuthLoading || done.current) return;
    done.current = true;
    run();
  }, [isAuthLoading]);
}
