import { ClientSelector } from "@/components/chat-v2/chat-input/client-selector";
import { SystemPromptSelector } from "@/components/chat-v2/chat-input/system-prompt-selector";
import { ChatHistoryRail } from "@/components/chat-v2/history/ChatHistoryRail";
import { MultiModelEmptyTraceDiagnosticsPanel } from "@/components/chat-v2/multi-model-empty-trace-diagnostics";
import { EditMessageAction } from "@/components/chat-v2/shared/edit-message-action";
import { SaveAsTestCaseAction } from "@/components/chat-v2/shared/save-as-test-case-action";
import { CspWorkbench } from "@/components/chat-v2/thread/csp-workbench";
import { ComputerTerminal } from "@/components/computer/ComputerTerminal";
import { ComputerTerminalPane } from "@/components/computer/ComputerTerminalPane";
import { AddServerModal } from "@/components/connection/AddServerModal";
import { EvalRawPayloadInspector } from "@/components/evals/eval-raw-payload-inspector";
import { SingleModelTraceDiagnosticsBody } from "@/components/evals/single-model-trace-diagnostics-body";
import { TraceViewModeTabs } from "@/components/evals/trace-view-mode-tabs";
import { LoggerView } from "@/components/logger-view";
import { ComparePaneSelect } from "@/components/playground/ComparePaneSelect";
import { IncludedPluginToolsSection } from "@/components/playground/IncludedPluginToolsSection";
import { AddPlaygroundEvent } from "@/components/playground/events/AddPlaygroundEvent";
import { EventTriggerButton } from "@/components/playground/events/EventTriggerButton";
import { PlaygroundEventsPane } from "@/components/playground/events/PlaygroundEventsPane";
import { EnvironmentToolsPane } from "@/components/playground/panes/EnvironmentToolsPane";
import { MultiServerToolsPaneInner } from "@/components/playground/panes/MultiServerToolsPane";
import { ClientStylePillSelector } from "@/components/shared/ClientStylePillSelector";
import { ResultsPanel } from "@/components/tools/ResultsPanel";
import SaveRequestDialog from "@/components/tools/SaveRequestDialog";
import { MultiModelPlaygroundCard } from "@/components/ui-playground/multi-model-playground-card";
import { PlaygroundCompareLayout } from "@/components/ui-playground/playground-compare-layout";
import { PlaygroundLeft } from "@/components/ui-playground/PlaygroundLeft";
import { RepeatPromptTip } from "@/components/ui-playground/repeat-prompt-tip";
import type { PlaygroundTool } from "@/shared/client-surfaces";
import { TokenPopover } from "./token-popover";

/**
 * What draws each Playground tool that has its own component, or each of its
 * components by name where it has several. A surface that shows the full set
 * passes this map to `createPlaygroundTools`, and the client page gets a view
 * only through `PlaygroundToolsHandle.view`, so nothing it imports reaches a
 * tool's module. A tool drawn inline, such as the tool approval switch, needs
 * only the handle's `has`.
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
  // The center header's Chat / Trace / Raw, the body Trace and Raw show, and
  // the Trace and Raw compare shows before its first message.
  "trace-views": {
    TraceViewModeTabs,
    SingleModelTraceDiagnosticsBody,
    MultiModelEmptyTraceDiagnosticsPanel,
  },
  "request-payloads": EvalRawPayloadInspector,
  logs: LoggerView,
  // The lanes, one lane, and which lane's tools the Tools tab lists.
  compare: {
    PlaygroundCompareLayout,
    MultiModelPlaygroundCard,
    ComparePaneSelect,
  },
  // The Tools tab with an environment, with servers, with none, the plugin
  // tools a chat includes, and its Save request dialog.
  "tool-runs": {
    EnvironmentToolsPane,
    MultiServerToolsPaneInner,
    PlaygroundLeft,
    IncludedPluginToolsSection,
    SaveRequestDialog,
  },
  "results-panel": ResultsPanel,
  // A sent prompt's action, and the tip offered for a prompt asked before.
  "save-as-test-case": { SaveAsTestCaseAction, RepeatPromptTip },
  // The Events tab, whose test dialog the trigger on each connection's card opens.
  "event-test-triggers": { PlaygroundEventsPane, EventTriggerButton },
  "event-test-connections": AddPlaygroundEvent,
  sessions: ChatHistoryRail,
  // The Shell tab's terminal on this machine, and on the cloud computer.
  shell: { ComputerTerminal, ComputerTerminalPane },
} satisfies Partial<Record<PlaygroundTool, unknown>>;

export type PlaygroundToolViews = typeof PLAYGROUND_TOOL_VIEWS;
