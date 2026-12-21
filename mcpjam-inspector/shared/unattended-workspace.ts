import type { PluginIconMetadata } from "./plugin-icons.js";
import type { ClientIntentInput } from "./client-session/types.js";
import type { PluginMentionSelection } from "./plugin-mentions.js";
import { parsePluginDeepLink, pluginDeepLinkMatchesRuntime, PluginDeepLinkError } from "./plugin-deep-link.js";

export interface RunAppCatalog {
  /** On the client page, where the client opens plugin links: the runtime whose links it takes. */
  deepLinks?: "chatgpt" | "codex";
  servers: Array<{
    serverId: string;
    name: string;
    icons?: PluginIconMetadata["serverIcons"];
    failed?: boolean;
    /**
     * The server's settings, on the client page; while they are open, with
     * the document its read tool last returned.
     */
    settings?: { document?: unknown };
    /** The server's @-mention search tool, on the client page, and what its last search found. */
    mentions?: { toolName: string; found?: { query: string; items: PluginMentionSelection["item"][] } };
    entries: Array<{
      kind: "global" | "thread" | "quick-action";
      toolName: string;
      title: string;
      toolIcons?: PluginIconMetadata["toolIcons"];
      unopenable?: string[];
    }>;
  }>;
}

export type RunAppOpenIntent = { kind: "open-app"; serverId: string; toolName: string; entrypoint: "global" | "thread" };
/** What a person does with a run's Apps besides opening one; only the client page offers these. */
export type RunAppPartIntent = Extract<ClientIntentInput, { kind: "quick-action" | "settings" | "mention" }>;
export type RunWorkspaceIntent = { kind: "retry-discovery"; serverId: string } | RunAppOpenIntent | RunAppPartIntent;

/**
 * The global App a plugin link in a reply opens: the one server whose global
 * entry has the link's tool, as the Playground resolves a link written in
 * chat. None for another link, or when no single App has that tool.
 */
export function deepLinkApp(catalog: RunAppCatalog | undefined, url: string): RunAppOpenIntent | undefined {
  let link: ReturnType<typeof parsePluginDeepLink>;
  try {
    link = parsePluginDeepLink(url);
  } catch (error) {
    if (error instanceof PluginDeepLinkError) return undefined;
    throw error;
  }
  const { toolName } = link;
  if (!catalog?.deepLinks || !pluginDeepLinkMatchesRuntime(link, catalog.deepLinks)) return undefined;
  const [owner, ...others] = catalog.servers.filter(({ entries }) =>
    entries.some((entry) => entry.kind === "global" && entry.toolName === toolName && !entry.unopenable));
  return owner && !others.length ? { kind: "open-app", serverId: owner.serverId, toolName, entrypoint: "global" } : undefined;
}

/** The mounted App tab fields the trusted run page receives from its host. */
export type RunAppTab = {
  id: string;
  title: string;
  serverId: string;
  serverName: string;
  kind: "app";
  loading: boolean;
  failed: boolean;
  ambiguous: boolean;
};

/** Host presentation only. These values never authorize execution or affect a bridge. */
export interface HarnessPresentation {
  theme?: "light" | "dark";
  hostStyle?: string;
  appCatalog?: RunAppCatalog;
  sharedWorkspace?: { id: string };
  messages?: Array<
    { role: "user" | "assistant"; text: string } | { role: "app" }
  >;
}

/** Project model history to inert text. Never retain tool payloads, images, or URLs. */
export function projectWorkspaceTranscript(
  history: readonly unknown[],
  hostContext?: unknown,
  hostConfig?: { hostStyle?: unknown } | null,
): HarnessPresentation {
  const messages: NonNullable<HarnessPresentation["messages"]> = [];
  for (const item of history.slice(-100)) {
    if (!item || typeof item !== "object") continue;
    const { role, content } = item as { role?: unknown; content?: unknown };
    if (role !== "user" && role !== "assistant" && role !== "tool") continue;
    if (role === "tool") {
      messages.push({ role: "app" });
      continue;
    }
    if (typeof content === "string") {
      messages.push({ role, text: content.slice(0, 8192) });
      continue;
    }
    if (!Array.isArray(content)) continue;
    const text = content
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("\n")
      .slice(0, 8192);
    if (text) messages.push({ role, text });
    if (
      content.some(
        (part) => part?.type === "tool-call" || part?.type === "tool-result",
      )
    )
      messages.push({ role: "app" });
  }
  const theme =
    hostContext && typeof hostContext === "object"
      ? (hostContext as { theme?: unknown }).theme
      : undefined;
  return {
    messages: messages.slice(-100),
    ...(typeof hostConfig?.hostStyle === "string"
      ? { hostStyle: hostConfig.hostStyle }
      : {}),
    ...(theme === "light" || theme === "dark" ? { theme } : {}),
  };
}

/** Presentation follows field precedence, not whole-object replacement. */
export function workspacePresentationHostConfig(
  base?: Record<string, unknown> | null,
  override?: Record<string, unknown> | null,
) {
  return { ...base, ...override };
}
