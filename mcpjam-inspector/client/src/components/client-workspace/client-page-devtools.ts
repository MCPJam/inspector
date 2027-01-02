import { createContext, useContext } from "react";
import type { PlaygroundToolsHandle } from "@/components/playground-tools/playground-tools-handle";

/**
 * The page's one way to Playground tools: a part renders a tool only from
 * this handle, which only `createPlaygroundTools` makes. With no provider
 * the page shows none, as on every surface where an agent, tester or study
 * guest acts.
 */
const DevtoolsContext = createContext<PlaygroundToolsHandle | undefined>(
  undefined,
);

/** Gives the parts below it their surface's Playground tools. */
export const ClientPageDevtoolsProvider = DevtoolsContext.Provider;

export function useClientPageDevtools(): PlaygroundToolsHandle | undefined {
  return useContext(DevtoolsContext);
}
