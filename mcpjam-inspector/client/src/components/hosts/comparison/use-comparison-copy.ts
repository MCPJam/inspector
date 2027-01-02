import { useCallback, useRef, useState } from "react";

export function useComparisonCopy(url: string, onBlocked?: () => void) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useCallback((button: HTMLButtonElement | null) => {
    trigger.current = button;
    if (!button) window.clearTimeout(timer.current);
  }, []);

  async function handleCopy() {
    const button = trigger.current;
    if (!button) return;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      console.debug("Comparison link clipboard write failed");
      if (button === trigger.current) onBlocked?.();
      return;
    }
    if (button !== trigger.current) return;
    window.clearTimeout(timer.current);
    setCopied(true);
    timer.current = window.setTimeout(() => setCopied(false), 2000);
  }

  return { copied, handleCopy, triggerRef };
}
