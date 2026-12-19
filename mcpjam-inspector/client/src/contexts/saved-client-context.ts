import { createContext, useContext } from "react";
import { useClientPageServices } from "@/components/client-workspace/client-page-services";
import type { HostSnapshot } from "@/lib/host-snapshot";

// The wrapper distinguishes a saved empty context from no client scope.
const SavedClientContext = createContext<HostSnapshot | null>(null);
const emptyHostContext = {};
export const SavedClientProvider = SavedClientContext.Provider;

export function useSavedClient() {
  return useContext(SavedClientContext);
}

export function useEffectiveHostContext() {
  const saved = useSavedClient();
  const ambient = useClientPageServices().useHostContext();
  return saved ? saved.hostContext ?? emptyHostContext : ambient;
}
