import type { ReactNode } from "react";
import { ClientPageDevtoolsProvider } from "@/components/client-workspace/client-page-devtools";
import type { PlaygroundToolsHandle } from "@/components/playground-tools/playground-tools-handle";

/**
 * A render `wrapper` that gives the conversation a surface's Playground
 * tools, as that surface's mount site does. The test makes the handle with
 * `createPlaygroundTools`, which only surfaces and tests may import.
 */
export function withDevtools(devtools: PlaygroundToolsHandle) {
  return function Devtools({ children }: { children: ReactNode }) {
    return (
      <ClientPageDevtoolsProvider value={devtools}>
        {children}
      </ClientPageDevtoolsProvider>
    );
  };
}
