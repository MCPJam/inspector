/**
 * Every UI surface that shows a client: the adapter that feeds its client
 * page, how it lays the page out, who uses it, and the Playground tools it
 * may show. Playground tools appear only where a person debugs or authors;
 * wherever an agent, tester or study guest acts, the client page appears
 * alone, because what they see is what a benchmark or a study measures.
 *
 * `CLIENT_SURFACES` is a `Record` over `CLIENT_SURFACE_IDS`, so a surface
 * named there without a classification fails the type check, and
 * `__tests__/client-surfaces.test.ts` names what each surface gets. The
 * desktop app has no entry: it loads the same web client from its embedded
 * server and shows these same surfaces.
 */

/**
 * The Playground's own tools, which no real client has: the client interface
 * definition's debugging and authoring tools, Events test triggers and
 * test-only connections, Sessions, Shell, Logs and the Tools tab's results.
 * `playground-tool-names.ts` lists the names each renders, and
 * `playground-tool-modules.ts` the modules each lives in.
 */
export const PLAYGROUND_TOOLS = [
  "trace-views", // Trace / Chat / Raw
  "request-payloads", // request-payload history
  "logs",
  "system-prompt", // system prompt and temperature
  "tool-approval-switch",
  "client-style-selector",
  "client-chip",
  "compare", // compare and multi-model
  "tool-debug-tabs", // a tool card's Data, Widget State, Model Context, Sandbox
  "inline-edit", // a tool card's Edit, Run with the edited input, Revert
  "message-edit", // editing a sent message, which reruns the turn
  "token-popover",
  "tool-runs", // the left panel's Tools tab
  "results-panel",
  "save-as-test-case",
  "add-server", // the composer's Add server
  "event-test-triggers",
  "event-test-connections",
  "sessions",
  "shell",
] as const;
export type PlaygroundTool = (typeof PLAYGROUND_TOOLS)[number];

export const CLIENT_SURFACE_IDS = [
  "playground",
  "compare-lanes",
  "record-pane",
  "replays",
  "user-testing",
  "swarms",
  "evals",
  "api",
  "events",
  "real-client-harness-runs",
] as const;
export type ClientSurfaceId = (typeof CLIENT_SURFACE_IDS)[number];

export interface ClientSurface {
  /** What feeds the client page: an adapter over `ClientSession`, or none. */
  adapter: "playground" | "tester" | "run" | "replay" | "none";
  /**
   * How the surface shows the client page: its parts in the Playground's
   * rails, only its conversation, the whole page, the page inside the study
   * frame, no screen at all, or the vendor's own client instead.
   */
  layouts: readonly (
    | "rails"
    | "conversation"
    | "page"
    | "study-frame"
    | "no-screen"
    | "vendor-client"
  )[];
  /** Who looks at the surface; `none` when nobody does. */
  audience: "developer" | "author" | "reviewer" | "tester" | "agent" | "none";
  /** The Playground tools `devtools` may carry onto this surface. */
  playgroundTools: readonly PlaygroundTool[];
}

const NO_TOOLS: readonly PlaygroundTool[] = [];
const RECORD_PANE_TOOLS: readonly PlaygroundTool[] = [
  "system-prompt",
  "tool-approval-switch",
  "client-chip",
  "tool-debug-tabs",
  "token-popover",
  "results-panel",
  "save-as-test-case",
  "add-server",
];

export const CLIENT_SURFACES: Record<ClientSurfaceId, ClientSurface> = {
  /** Signed in, a signed-out guest, or the local Inspector. */
  playground: {
    adapter: "playground",
    layouts: ["rails"],
    audience: "developer",
    playgroundTools: PLAYGROUND_TOOLS,
  },
  /** One conversation and one Playground adapter per lane. */
  "compare-lanes": {
    adapter: "playground",
    layouts: ["conversation"],
    audience: "developer",
    playgroundTools: PLAYGROUND_TOOLS,
  },
  /**
   * The eval editor's Record pane, bound to the case being written. As
   * today (`eval-live-chat-panel.tsx`), it has no header chrome, compare or
   * rails, and turns off inline and message edit, so only the tools inside
   * the conversation and composer remain.
   */
  "record-pane": {
    adapter: "playground",
    layouts: ["page"],
    audience: "author",
    playgroundTools: RECORD_PANE_TOOLS,
  },
  /** Trace views and replays of recorded sessions: read-only review. */
  replays: {
    adapter: "replay",
    layouts: ["page", "conversation"],
    audience: "reviewer",
    playgroundTools: ["trace-views", "request-payloads", "tool-debug-tabs"],
  },
  /** Testers and guests on study links, and the study preview. */
  "user-testing": {
    adapter: "tester",
    layouts: ["study-frame"],
    audience: "tester",
    playgroundTools: NO_TOOLS,
  },
  swarms: {
    adapter: "run",
    layouts: ["page"],
    audience: "agent",
    playgroundTools: NO_TOOLS,
  },
  /** Hosted and local eval runs. */
  evals: {
    adapter: "run",
    layouts: ["page"],
    audience: "agent",
    playgroundTools: NO_TOOLS,
  },
  /** The v1 API. Servers, Apps and the model still see the client. */
  api: {
    adapter: "none",
    layouts: ["no-screen"],
    audience: "none",
    playgroundTools: NO_TOOLS,
  },
  /** Event turns. Servers, Apps and the model still see the client. */
  events: {
    adapter: "none",
    layouts: ["no-screen"],
    audience: "none",
    playgroundTools: NO_TOOLS,
  },
  /**
   * Runs whose client is Claude Code, Codex, Copilot CLI, Cursor or
   * OpenCode: the vendor's own client draws them, with no client page.
   */
  "real-client-harness-runs": {
    adapter: "none",
    layouts: ["vendor-client"],
    audience: "agent",
    playgroundTools: NO_TOOLS,
  },
};
