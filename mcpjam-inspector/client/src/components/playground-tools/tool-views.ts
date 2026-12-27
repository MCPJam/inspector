import { ClientSelector } from "@/components/chat-v2/chat-input/client-selector";
import { SystemPromptSelector } from "@/components/chat-v2/chat-input/system-prompt-selector";
import { EditMessageAction } from "@/components/chat-v2/shared/edit-message-action";
import { CspWorkbench } from "@/components/chat-v2/thread/csp-workbench";
import { AddServerModal } from "@/components/connection/AddServerModal";
import { ClientStylePillSelector } from "@/components/shared/ClientStylePillSelector";
import type { PlaygroundTool } from "@/shared/client-surfaces";
import { TokenPopover } from "./token-popover";

/**
 * What draws each Playground tool that has its own component. The client
 * page gets one only through `PlaygroundToolsHandle.view`, so nothing it
 * imports reaches a tool's module. A tool drawn inline, such as the tool
 * approval switch, needs only the handle's `has`.
 */
export const PLAYGROUND_TOOL_VIEWS = {
  "client-chip": ClientSelector,
  "client-style-selector": ClientStylePillSelector,
  "system-prompt": SystemPromptSelector,
  "add-server": AddServerModal,
  "token-popover": TokenPopover,
  // The debug tabs' Sandbox tab; the others show the tool call's own data.
  "tool-debug-tabs": CspWorkbench,
  "message-edit": EditMessageAction,
} satisfies Partial<Record<PlaygroundTool, unknown>>;

export type PlaygroundToolViews = typeof PLAYGROUND_TOOL_VIEWS;
