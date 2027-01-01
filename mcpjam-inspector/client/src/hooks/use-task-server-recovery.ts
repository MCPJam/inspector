import { useEffect, useRef } from "react";
import { delay } from "@/lib/delay";
import { toast } from "@/lib/toast";

/** Choose the server once on entry. A manual run takes precedence. */
export function useTaskServerRecovery(
  find: (() => Promise<string | undefined>) | undefined,
  select: ((name: string) => void) | undefined,
  selected?: string,
) {
  const checked = useRef(false);
  useEffect(() => {
    if (!find || !select || checked.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    const discover = async () => {
      for (const backoff of [0, 1000, 3000]) {
        if (backoff) await delay(backoff, signal);
        let name;
        try {
          name = await find();
        } catch (error) {
          if (signal.aborted || backoff === 3000) throw error;
          continue;
        }
        if (signal.aborted) return;
        checked.current = true;
        if (name && name !== selected) select(name);
        return;
      }
    };
    void discover().catch(() => {
      if (!signal.aborted)
        toast.error("Couldn't check for unfinished Tasks runs. Reopen Conformance to try again.");
    });
    return () => controller.abort();
  }, [find, select, selected]);
}
