/**
 * The accessible names of every Playground tool, as the UI renders them, and
 * the product chrome a client page must not show either. A client page's
 * accessibility tree must contain none of them. A `RegExp` stands for a name
 * that carries data, such as the client's name.
 */
import type { PlaygroundTool } from "./client-surfaces";

export interface RenderedName {
  /** The control's ARIA role; absent for a text label. */
  role?:
    | "button"
    | "combobox"
    | "complementary"
    | "dialog"
    | "group"
    | "heading"
    | "img"
    | "link"
    | "menuitem"
    | "switch"
    | "tab"
    | "tablist"
    | "textbox";
  name: string | RegExp;
  /**
   * A plain word that a server or App may also give one of its client parts,
   * such as an App titled "Chat". It counts as the Playground tool only
   * outside `CLIENT_NAMED_PARTS`, where such titles show.
   */
  generic?: true;
}

const button = (name: string | RegExp): RenderedName => ({
  role: "button",
  name,
});
const generic = (rendered: RenderedName): RenderedName => ({
  ...rendered,
  generic: true,
});

/** The client parts that list what servers and Apps name: an App called "Chat" shows here. */
export const CLIENT_NAMED_PARTS: readonly RenderedName[] = [
  { role: "complementary", name: "App sidebar" },
  { role: "tablist", name: "Side panel" },
];

export const PLAYGROUND_TOOL_NAMES: Readonly<
  Record<PlaygroundTool, readonly RenderedName[]>
> = {
  "trace-views": [
    generic(button("Chat")),
    generic(button("Trace")),
    generic(button("Raw")),
  ],
  "request-payloads": [
    { role: "tablist", name: "Raw payload views" },
    { role: "tab", name: "Key inspector" },
    { role: "tab", name: "Full payload" },
    { role: "textbox", name: "Search full payload" },
  ],
  // The right rail's tab and its "+" menu entry, then the log's own controls.
  logs: [
    generic(button("Logs")),
    generic({ role: "menuitem", name: "Logs" }),
    button("Export logs as JSON file"),
    button("Clear all messages"),
  ],
  "system-prompt": [
    button("System Prompt & Temperature"),
    { role: "dialog", name: "System Prompt & Temperature" },
  ],
  // The label beside the switch, which has no name of its own.
  "tool-approval-switch": [{ name: "Tool Approval" }],
  "client-style-selector": [{ role: "group", name: "Client style" }],
  "client-chip": [button(/^Client: /), button(/^Compare panes: /)],
  compare: [
    { role: "switch", name: "Use multiple models" },
    { role: "tablist", name: "Clients" },
    // Which lane's tools the Tools tab lists.
    { role: "combobox", name: "Pane" },
  ],
  "tool-debug-tabs": [
    generic(button("Data")),
    button("Widget State"),
    button("Model Context"),
    generic(button("Sandbox")),
  ],
  "inline-edit": [
    button("Edit input and output"),
    button("Done editing"),
    button("Run tool with edited input"),
    button("Revert edits"),
  ],
  "message-edit": [
    button("Edit message"),
    { role: "textbox", name: "Edit message" },
  ],
  // The icon inside the trigger, whose name also carries the percentage used.
  "token-popover": [{ role: "img", name: "Model context usage" }],
  "tool-runs": [
    generic(button("Tools")),
    button("Refresh tools"),
    button("Refresh environment tools"),
    button("Save request"),
    { role: "heading", name: "Plugin tools in this chat" },
  ],
  "results-panel": [generic({ role: "heading", name: "Response" })],
  "save-as-test-case": [
    button("Save this prompt as a test case"),
    button("Save as test case"),
    { role: "dialog", name: "Save as test case" },
  ],
  "add-server": [
    button("Add server"),
    { role: "dialog", name: "Add MCP Server" },
  ],
  "event-test-triggers": [
    button("Trigger event"),
    { role: "dialog", name: "Trigger event" },
    { role: "textbox", name: "Test event data" },
  ],
  "event-test-connections": [
    button("Connect event"),
    { role: "dialog", name: "Connect event" },
    { role: "textbox", name: "Search event types" },
  ],
  // The tab, then the rail's Sessions and Shared Sessions sections.
  sessions: [
    generic(button("Sessions")),
    button(/^(?:Shared s|S)essions section$/),
    button(/^New chat in (?:Shared )?Sessions$/),
    button(/^Archive all sessions in (?:Shared )?Sessions$/),
  ],
  shell: [
    generic(button("Shell")),
    generic({ role: "menuitem", name: "Shell" }),
    button("Open terminal"),
    button("Clear terminal"),
    { role: "textbox", name: "Terminal input" },
  ],
};

/**
 * MCPJam's own chrome, kept off a client page too. Three carry a longer name
 * than the label they show: Connect your agent, Star and Ask.
 */
export const PRODUCT_CHROME_NAMES: readonly RenderedName[] = [
  button("Upgrade"),
  button("Onboard your agent to MCPJam"),
  { role: "link", name: "Star MCPJam/inspector on GitHub" },
  button("Ask MCPJam"),
];
