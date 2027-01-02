import { useEffect, useState } from "react";

/**
 * Steps through `[holdMs, frame]` pairs and starts over, so a motion story
 * plays on its own instead of behind a replay button. Pass a module-level
 * array: a new one each render restarts the timer.
 */
export function useLoopingFrames<T>(frames: readonly (readonly [number, T])[]) {
  const [state, setState] = useState(() => ({
    index: 0,
    loopStartedAt: Date.now(),
  }));

  useEffect(() => {
    const timer = setTimeout(
      () =>
        setState(({ index, loopStartedAt }) => {
          const next = (index + 1) % frames.length;
          return {
            index: next,
            loopStartedAt: next === 0 ? Date.now() : loopStartedAt,
          };
        }),
      frames[state.index][0],
    );
    return () => clearTimeout(timer);
  }, [frames, state.index]);

  return { frame: frames[state.index][1], loopStartedAt: state.loopStartedAt };
}
