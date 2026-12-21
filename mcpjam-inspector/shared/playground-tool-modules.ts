/**
 * Where each Playground tool's code lives, as `@/` module paths without an
 * extension: a folder matches its `index`, and a trailing `/**` matches
 * everything below. `client/scripts/check-client-page-imports.mjs` forbids
 * all of them on the client page's import graph and never baselines one, so
 * the page draws a tool only from its `devtools` handle, whose `tool-views`
 * imports these modules.
 *
 * A tool with no module of its own is drawn inline by the conversation, which
 * shows it only when the handle `has` it.
 */
import type { PlaygroundTool } from "./client-surfaces";

export const PLAYGROUND_TOOL_MODULES: Readonly<
  Record<PlaygroundTool, readonly string[]>
> = {
  "trace-views": [
    "@/components/evals/trace-view-mode-tabs",
    "@/components/evals/single-model-trace-diagnostics-body",
    "@/components/evals/trace-viewer",
    "@/components/evals/trace-raw-view",
    "@/components/chat-v2/multi-model-empty-trace-diagnostics",
  ],
  "request-payloads": ["@/components/evals/eval-raw-payload-inspector"],
  logs: ["@/components/logger-view"],
  "system-prompt": ["@/components/chat-v2/chat-input/system-prompt-selector"],
  "tool-approval-switch": [],
  "client-style-selector": ["@/components/shared/ClientStylePillSelector"],
  "client-chip": ["@/components/chat-v2/chat-input/client-selector"],
  compare: [
    "@/components/ui-playground/playground-compare-layout",
    "@/components/ui-playground/multi-model-playground-card",
    "@/components/playground/ComparePaneSelect",
  ],
  // The Sandbox tab's workbench UI; the widget host also uses its parsers.
  "tool-debug-tabs": [
    "@/components/chat-v2/thread/csp-workbench",
    "@/components/chat-v2/thread/csp-workbench/CspWorkbench",
  ],
  "inline-edit": [],
  "message-edit": ["@/components/chat-v2/shared/edit-message-action"],
  // The hover card `playground-tools/token-popover` builds the ring from.
  "token-popover": ["@/components/chat-v2/chat-input/context"],
  "tool-runs": [
    "@/components/ui-playground/PlaygroundLeft",
    "@/components/playground/panes/**",
    "@/components/playground/IncludedPluginToolsSection",
    "@/components/tools/SaveRequestDialog",
  ],
  "results-panel": ["@/components/tools/ResultsPanel"],
  "save-as-test-case": [
    "@/components/chat-v2/shared/save-as-test-case-action",
    "@/components/ui-playground/repeat-prompt-tip",
  ],
  "add-server": ["@/components/connection/AddServerModal"],
  "event-test-triggers": [
    "@/components/playground/events/PlaygroundEventsPane",
    "@/components/playground/events/EventTriggerButton",
  ],
  "event-test-connections": [
    "@/components/playground/events/AddPlaygroundEvent",
  ],
  sessions: ["@/components/chat-v2/history/ChatHistoryRail"],
  shell: [
    "@/components/computer/ComputerTerminal",
    "@/components/computer/ComputerTerminalPane",
  ],
};
