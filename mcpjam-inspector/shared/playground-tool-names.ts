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
}

const button = (name: string | RegExp): RenderedName => ({
  role: "button",
  name,
});

export const PLAYGROUND_TOOL_NAMES: Readonly<
  Record<PlaygroundTool, readonly RenderedName[]>
> = {
  "trace-views": [button("Chat"), button("Trace"), button("Raw")],
  "request-payloads": [
    { role: "tablist", name: "Raw payload views" },
    { role: "tab", name: "Key inspector" },
    { role: "tab", name: "Full payload" },
  ],
  // The right rail's tab and its "+" menu entry.
  logs: [button("Logs"), { role: "menuitem", name: "Logs" }],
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
  ],
  "tool-debug-tabs": [
    button("Data"),
    button("Widget State"),
    button("Model Context"),
    button("Sandbox"),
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
  "tool-runs": [button("Tools")],
  "results-panel": [{ role: "heading", name: "Response" }],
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
  ],
  "event-test-connections": [
    button("Connect event"),
    { role: "dialog", name: "Connect event" },
  ],
  sessions: [button("Sessions")],
  shell: [button("Shell"), { role: "menuitem", name: "Shell" }],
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
