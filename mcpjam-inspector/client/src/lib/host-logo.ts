import {
  DEFAULT_HOST_STYLE,
  isKnownHostStyleId,
  type HostThemeMode,
} from "@/lib/client-styles";
import {
  getScenarioHostLogo,
  resolveHostLogoByDisplayName,
  resolveHostStyleByDisplayName,
} from "@/lib/scenario-client-style";
import { getHostLogoSrc, UNKNOWN_HOST_LOGO } from "@/lib/host-ui-metadata";

export { UNKNOWN_HOST_LOGO };

export function resolveWebHostAlias(hostId: string | null | undefined) {
  if (hostId === "web-claude") return "claude";
  if (hostId === "web-chatgpt") return "chatgpt";
  return hostId ?? null;
}

/**
 * Hosts don't persist which catalog template they came from, so a client's logo
 * has to be inferred from its display name.
 *
 * There were two inference strategies in the tree and they disagreed, which is
 * how the same custom client ended up with a different mark in each
 * single-select picker. Neither was a superset of the other:
 *
 * - The hint table places DECORATED names (`Cursor (staging)`), which an exact
 *   match cannot.
 * - The exact style-name pass places custom registered styles the hint table
 *   cannot list.
 *
 * So this runs hints first — preserving what the canvas selector already
 * rendered for every name it covered — then the exact pass, then the generic MCP
 * mark. That mark is never wrong, just anonymous, which beats an empty circle.
 */
const LOGO_NAME_HINTS: Array<[RegExp, string]> = [
  [/mcp-?jam/i, "mcpjam"],
  // BEFORE the bare /claude[ -]?code/i: "Claude Code Desktop" and "Claude
  // Code Web" are their own hosts.
  [/claude[ -]?code[ -]?desktop/i, "claude-code-desktop"],
  [/claude[ -]?code[ -]?web/i, "claude-code-web"],
  [/claude[ -]?code/i, "claude-code"],
  // BEFORE the bare /claude/i below, same ordering trap as claude-code: a host
  // named "Claude Desktop" would otherwise resolve to the web app's mark.
  [/claude[ -]?desktop/i, "claude-desktop"],
  [/claude[ -]?ios/i, "claude-ios"],
  [/claude[ -]?android/i, "claude-android"],
  [/claude/i, "claude"],
  // BEFORE the bare /chatgpt|openai/i, most specific first.
  [/chatgpt[ -]?work[ -]?desktop/i, "chatgpt-work-desktop"],
  [/chatgpt[ -]?work/i, "chatgpt-work"],
  [/chatgpt[ -]?desktop/i, "chatgpt-desktop"],
  [/chatgpt[ -]?ios/i, "chatgpt-ios"],
  [/chatgpt[ -]?android/i, "chatgpt-android"],
  [/chatgpt|openai/i, "chatgpt"],
  [/codex[ -]?cli/i, "codex-cli"],
  [/codex/i, "codex"],
  [/agent[ -]?core/i, "agentcore"],
  [/n8n/i, "n8n"],
  [/opencode/i, "opencode"],
  [/copilot[ -]cli/i, "copilot-cli"],
  [/github[ -]copilot[ -]desktop/i, "github-copilot"],
  // Skip GitHub names so "GitHub Copilot in VS Code" reaches /vs ?code/i and
  // bare "GitHub Copilot" falls back to the generic mark instead of Microsoft 365.
  [/^(?!.*github).*copilot/i, "copilot"],
  // BEFORE both Cursor hints: Grokbot's connector sends Cursor's handshake, so
  // a name like "Grokbot via Cursor" is Grokbot. Grok Build is Cursor itself, so
  // "Cursor (Grok Build)" is not. Other names that mention Grok keep their own
  // host and reach the bare /grok/i below.
  [/grokbot.*(cursor|grok[ -]?build)|(cursor|grok[ -]?build).*grokbot/i, "grokbot"],
  [/^(?!.*grok[ -]?build).*(grok.*cursor|cursor.*grok)/i, "grokbot"],
  // BEFORE the bare /cursor/i, same ordering trap as claude-code above: a host
  // named "Cursor CLI" must resolve to the `cursor-cli` id, not to `cursor`.
  // The two happen to share a logo file today, so this is about the resolved ID
  // being right (theme-keyed lookups and anything else that keys off it), not
  // about the pixels.
  [/(cursor|grok[ -]?build)[ -]?cli\b/i, "cursor-cli"],
  // Cursor was renamed Grok Build; it keeps the `cursor` id.
  [/cursor|grok[ -]?build/i, "cursor"],
  [/vs ?code/i, "vscode"],
  [/goose/i, "goose"],
  [/cline/i, "cline"],
  // Matches the product name and the ADK client name the wire actually sends.
  [/gemini|google[ -]?adk/i, "gemini"],
  [/perplexity/i, "perplexity"],
  [/notion/i, "notion"],
  [/grok/i, "grokbot"],
  [/\bmuse\b/i, "muse"],
  [/slack/i, "slack"],
  [/mistral|\ble chat\b/i, "mistral"],
];

/**
 * The host id a free-text client name points at, or `null` when nothing in the
 * hint table matches.
 *
 * Runs the same two passes {@link resolveHostLogoByName} does, in the same
 * order, for callers that need the ID rather than the pixels — deduping a live
 * host against its catalog preset, for instance. Sharing the hint table matters
 * because its ordering is load-bearing (`claude-code` before `claude`) and a
 * second copy would drift.
 *
 * The two functions cannot share a body: a logo has to come from the registry
 * for a custom style and from static metadata for a built-in, while an ID is
 * just an ID.
 */
export function resolveHostStyleByName(name: string): string | null {
  for (const [pattern, hostId] of LOGO_NAME_HINTS) {
    if (pattern.test(name)) return hostId;
  }
  // BOTH passes, in the same order the logo resolver runs them. The hint table
  // alone misses every custom registered style.
  return resolveHostStyleByDisplayName(name);
}

export function resolveHostLogoByName(
  name: string,
  themeMode?: HostThemeMode | null,
): string {
  // Deliberately NOT `resolveHostStyleByName` here, even though it runs these
  // same two passes. The passes resolve to ids from different places and only
  // one of them is in this module's static metadata: the hint table lists
  // built-ins, while the exact-name pass also matches CUSTOM registered
  // styles, whose logos live in the style registry. Routing those through
  // `getHostLogoSrc` finds nothing and renders the generic MCP mark, so each
  // pass keeps the lookup that can actually serve it.
  for (const [pattern, hostId] of LOGO_NAME_HINTS) {
    if (pattern.test(name)) return getHostLogoSrc(hostId, themeMode);
  }
  return resolveHostLogoByDisplayName(name, themeMode) ?? UNKNOWN_HOST_LOGO;
}

/**
 * A saved client's logo, for the client list and the host canvas alike. A style
 * someone chose decides it, so a renamed client ("Codex QA") keeps its mark.
 * The default style is what a client gets when nobody chose one, so there, as
 * with a missing or unregistered style, a recognised name decides ("Grok
 * Build" shows Cursor's). A name that matches nothing leaves the default
 * style's own mark.
 */
export function resolveHostLogo(
  host: { name: string; hostStyle?: string | null },
  themeMode?: HostThemeMode | null,
): string {
  const hostStyle = resolveWebHostAlias(host.hostStyle);
  if (
    isKnownHostStyleId(hostStyle) &&
    (hostStyle !== DEFAULT_HOST_STYLE.id ||
      resolveHostStyleByName(host.name) === null)
  ) {
    return getScenarioHostLogo(hostStyle, undefined, themeMode);
  }
  return resolveHostLogoByName(host.name, themeMode);
}
