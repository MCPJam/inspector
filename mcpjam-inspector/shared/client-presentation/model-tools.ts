/**
 * Which built-in tools a client's model gets on each surface. The policy reads
 * the owner tag a built-in tool carries, `_toolOwner`, beside its
 * `_toolOrigin`:
 *
 *   - `client`: the client's own tools (web search, a shell, a browser), which
 *     its model gets wherever the client runs.
 *   - `playground`: MCPJam's tooling around the client, such as the workspace
 *     tools, which only a person debugging or authoring gets. The MCP Events
 *     tools a Playground turn adds follow `playgroundTools` too.
 *   - `run`: a run's own verbs, which no client offers, so each run records
 *     the ones it offered.
 *
 * A tool with no tag passes untouched, as a server's, an App's or a skill's
 * does, so a builder whose tools the policy must filter or record tags them.
 */
import type { HarnessSurface } from "../harness-descriptors";

export type ModelToolOwner = "client" | "playground" | "run";

/**
 * Where a client presents itself. HARN-266's `ClientSurfaceId`
 * (`shared/client-surfaces.ts`) replaces this once the stack lands on it.
 */
export type PresentationSurface = HarnessSurface;

export interface ModelToolPolicy {
  /** Whether the model gets the Playground's own tools. */
  readonly playgroundTools: boolean;
  /** The run-only tools this surface may offer; empty off runs. */
  readonly runOnly: readonly string[];
}

/**
 * Runs keep the fixed verbs every engine uses to reach an App rendered during
 * its turn, and swarms also drive Apps by Computer Use (ruling O3).
 */
const WIDGET_TOOL_VERBS = ["widget_tools", "widget_call_tool"];
const CLIENT_TOOLS_ONLY: ModelToolPolicy = {
  playgroundTools: false,
  runOnly: [],
};

/** A `Record`, so a new surface does not compile until it is classified. */
const POLICIES: Readonly<Record<PresentationSurface, ModelToolPolicy>> = {
  // A person debugs or authors here.
  playground: { playgroundTools: true, runOnly: [] },
  local: { playgroundTools: true, runOnly: [] },
  // A client page serves a tester or a guest.
  "user-testing": CLIENT_TOOLS_ONLY,
  guests: CLIENT_TOOLS_ONLY,
  // No screen.
  api: CLIENT_TOOLS_ONLY,
  events: CLIENT_TOOLS_ONLY,
  // Runs.
  evals: { playgroundTools: false, runOnly: WIDGET_TOOL_VERBS },
  swarms: {
    playgroundTools: false,
    runOnly: [...WIDGET_TOOL_VERBS, "computer", "finish_widget"],
  },
};

export function modelToolPolicy(surface: PresentationSurface): ModelToolPolicy {
  return POLICIES[surface];
}

/** The owner tag a built-in tool carries, or `undefined` for any other tool. */
export function modelToolOwner(tool: unknown): ModelToolOwner | undefined {
  if (typeof tool !== "object" || tool === null || !("_toolOwner" in tool))
    return undefined;
  const owner = tool._toolOwner;
  return owner === "client" || owner === "playground" || owner === "run"
    ? owner
    : undefined;
}

/**
 * The tools `policy` lets a surface's model have, and the run-only ones among
 * them, for the run to record. Returns `tools` itself when it keeps them all.
 */
export function admitModelTools<T>(
  tools: Record<string, T>,
  policy: ModelToolPolicy,
): { tools: Record<string, T>; runOnly: string[] } {
  const kept: Record<string, T> = {};
  const runOnly: string[] = [];
  for (const [name, tool] of Object.entries(tools)) {
    const owner = modelToolOwner(tool);
    if (owner === "playground" && !policy.playgroundTools) continue;
    if (owner === "run") {
      if (!policy.runOnly.includes(name)) continue;
      runOnly.push(name);
    }
    kept[name] = tool;
  }
  const keptAll = Object.keys(kept).length === Object.keys(tools).length;
  return { tools: keptAll ? tools : kept, runOnly };
}
