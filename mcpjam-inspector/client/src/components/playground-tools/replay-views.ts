import { CspWorkbench } from "@/components/chat-v2/thread/csp-workbench";
import type { PlaygroundToolViews } from "./tool-views";

/**
 * What a trace view's transcript draws through its handle. The trace viewer
 * is the trace view itself, so only the tool card's Sandbox tab comes this
 * way, and the viewer loads none of the Playground's other tools.
 */
export const REPLAY_TOOL_VIEWS = {
  "tool-debug-tabs": CspWorkbench,
} satisfies Partial<PlaygroundToolViews>;
