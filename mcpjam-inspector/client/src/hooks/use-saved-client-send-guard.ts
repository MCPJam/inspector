import { useEffect, useMemo, useRef } from "react";
import { ContinuationChangedError } from "@/lib/continuation-changed";

/** Refuse stale preparation and continuations without caching credentials. */
export function useSavedClientSendGuard(signature: string | undefined, conversation?: string) {
  const state = useRef({ signature, conversation, generation: 0, mounted: true });
  const accepted = useRef<number | null>(null);
  const sentWith = useRef(new Map<string, string | undefined>());
  if (state.current.signature !== signature) {
    state.current.signature = signature;
    state.current.generation += 1;
    // A reopened conversation's pending turns continue only under the identity
    // they were sent with; a different client, a later change or Stop refuses them.
    if (state.current.conversation !== conversation) {
      state.current.conversation = conversation;
      if (conversation !== undefined && sentWith.current.get(conversation) === signature) {
        accepted.current = state.current.generation;
      }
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
      if (state.current.conversation !== undefined) {
        sentWith.current.set(state.current.conversation, state.current.signature);
      }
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
