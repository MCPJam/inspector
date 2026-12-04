import { useCallback, useSyncExternalStore } from "react";
import type { BillingInterval } from "@/hooks/useOrganizationBilling";

const listeners = new Set<() => void>();
const sessionChoices = new Map<string, BillingInterval>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function useBillingIntervalPreference(
  userId: string | null,
  organizationId: string | null,
) {
  const key =
    userId && organizationId
      ? `mcpjam.billingInterval:${encodeURIComponent(userId)}:${encodeURIComponent(organizationId)}`
      : null;
  const interval = useSyncExternalStore(
    subscribe,
    (): BillingInterval => {
      if (!key) return "monthly";
      const sessionChoice = sessionChoices.get(key);
      if (sessionChoice) return sessionChoice;
      try {
        return window.localStorage.getItem(key) === "annual" ? "annual" : "monthly";
      } catch {
        return "monthly";
      }
    },
    (): BillingInterval => "monthly",
  );
  const setPreference = useCallback(
    (next: BillingInterval) => {
      if (!key) return;
      try {
        window.localStorage.setItem(key, next);
        sessionChoices.delete(key);
      } catch {
        sessionChoices.set(key, next);
      }
      listeners.forEach((listener) => listener());
    },
    [key],
  );
  return [interval, setPreference] as const;
}
