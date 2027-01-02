import type { ReactNode } from "react";
import { ClientPageDevtoolsProvider } from "@/components/client-workspace/client-page-devtools";
import { EditMessageAction } from "@/components/chat-v2/shared/edit-message-action";
import { CspWorkbench } from "@/components/chat-v2/thread/csp-workbench";
import type { PlaygroundToolsHandle } from "@/components/playground-tools/playground-tools-handle";
import type { PlaygroundToolViews } from "@/components/playground-tools/tool-views";

/**
 * What a transcript draws from its handle: message edit and a tool card's
 * Sandbox tab. A test of the thread passes these rather than every tool.
 */
export const TRANSCRIPT_TOOL_VIEWS = {
  "message-edit": EditMessageAction,
  "tool-debug-tabs": CspWorkbench,
} satisfies Partial<PlaygroundToolViews>;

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
