import { useEffect, useMemo, useRef } from "react";
import { ContinuationChangedError } from "@/lib/continuation-changed";

/** Refuse stale preparation and continuations without caching credentials. */
export function useSavedClientSendGuard(signature: string | undefined, conversation?: string) {
  const state = useRef({ signature, conversation, generation: 0, mounted: true });
  const accepted = useRef<number | null>(null);
  if (state.current.signature !== signature) {
    state.current.signature = signature;
    state.current.generation += 1;
    // A newly opened conversation's pending turns continue under the identity
    // it opened with; only a later change or Stop refuses them.
    if (state.current.conversation !== conversation) {
      state.current.conversation = conversation;
      accepted.current = state.current.generation;
    }
  }
  useEffect(() => {
    state.current.mounted = true;
    return () => {
      state.current.mounted = false;
      state.current.generation += 1;
    };
  }, []);
  return useMemo(() => ({
    begin() {
      const generation = state.current.generation;
      accepted.current = generation;
      return () => state.current.mounted && state.current.generation === generation;
    },
    cancel() {
      state.current.generation += 1;
    },
    assertCurrent() {
      if (state.current.signature === undefined) return;
      if (!state.current.mounted || (accepted.current !== null && accepted.current !== state.current.generation)) {
        throw new ContinuationChangedError();
      }
    },
  }), []);
}
