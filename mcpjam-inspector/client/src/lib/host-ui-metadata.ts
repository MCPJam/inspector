import type { HostThemeMode } from "@/lib/client-styles";
import mcpjamLogo from "/mcp_jam.svg";
import claudeLogo from "/claude_logo.png";
import claudeDesktopLogo from "/claude-desktop-logo.png";
import claudeCodeLogo from "/claude_code_logo.png";
import openaiLogo from "/openai_logo.png";
import chatgptDesktopLogo from "/chatgpt_desktop_logo.png";
import mistralLogo from "/mistral_logo.png";
import gooseLogoDark from "/goose_logo_dark.png";
import gooseLogoLight from "/goose_logo_light.png";
import cursorLogo from "/cursor_logo.png";
import codexLogo from "/codex-logo.svg";
import openCodeLogoLight from "/opencode-logo-light.svg";
import openCodeLogoDark from "/opencode-logo-dark.svg";
import copilotLogo from "/copilot_logo.png";
import githubCopilotLogoDark from "/github_copilot_logo_dark.png";
import githubCopilotLogoLight from "/github_copilot_logo_light.png";
import githubDesktopLogoDark from "/github_desktop_logo_dark.png";
import githubDesktopLogoLight from "/github_desktop_logo_light.png";
import vscodeLogo from "/vscode_logo.svg";
import bedrockLogo from "/bedrock_logo.svg";
import n8nLogo from "/n8n_logo.svg";
import perplexityLogo from "/perplexity_logo.svg";
import clineLogoDark from "/cline_logo_dark.svg";
import clineLogoLight from "/cline_logo_light.svg";
import notionLogo from "/notion_logo.png";
import slackLogo from "/slack_logo.png";
import geminiLogo from "/google_logo.png";
import grokbotLogo from "/grokbot_logo.png";
import museLogo from "/muse_logo.png";

export const DEFAULT_CATALOG_HOST_ID = "mcpjam";

export const UNKNOWN_HOST_LOGO = "/mcp.svg";

const LOGO_BY_HOST_ID: Record<string, string> = {
  mcpjam: mcpjamLogo,
  claude: claudeLogo,
  "claude-desktop": claudeDesktopLogo,
  "claude-code": claudeCodeLogo,
  // The desktop and web variants carry their app's mark, not the CLI's.
  "claude-code-desktop": claudeDesktopLogo,
  "claude-code-web": claudeLogo,
  "claude-ios": claudeLogo,
  "claude-android": claudeLogo,
  chatgpt: openaiLogo,
  "chatgpt-desktop": chatgptDesktopLogo,
  "chatgpt-ios": openaiLogo,
  "chatgpt-android": openaiLogo,
  "chatgpt-work": openaiLogo,
  "chatgpt-work-desktop": chatgptDesktopLogo,
  mistral: mistralLogo,
  goose: gooseLogoLight,
  slack: slackLogo,
  cursor: cursorLogo,
  // Same mark as the IDE: one Cursor brand, two products. Mapped explicitly
  // because an id absent from this record falls back to the anonymous MCP mark.
  "cursor-cli": cursorLogo,
  codex: codexLogo,
  "codex-cli": codexLogo,
  opencode: openCodeLogoLight,
  // Desktop uses the GitHub mark. The CLI keeps the Copilot headphones.
  // `copilot` below is Microsoft 365 Copilot.
  "github-copilot": githubDesktopLogoDark,
  "copilot-cli": githubCopilotLogoLight,
  copilot: copilotLogo,
  vscode: vscodeLogo,
  agentcore: bedrockLogo,
  n8n: n8nLogo,
  // The Gemini spark; the file is named for the vendor, not the product.
  gemini: geminiLogo,
  perplexity: perplexityLogo,
  cline: clineLogoLight,
  notion: notionLogo,
  grokbot: grokbotLogo,
  muse: museLogo,
};

const LOGO_BY_HOST_ID_AND_THEME: Record<
  string,
  { light: string; dark: string } | undefined
> = {
  opencode: {
    light: openCodeLogoLight,
    dark: openCodeLogoDark,
  },
  goose: {
    light: gooseLogoLight,
    dark: gooseLogoDark,
  },
  cline: {
    light: clineLogoLight,
    dark: clineLogoDark,
  },
  "github-copilot": {
    light: githubDesktopLogoDark,
    dark: githubDesktopLogoLight,
  },
  "copilot-cli": {
    light: githubCopilotLogoLight,
    dark: githubCopilotLogoDark,
  },
};

export function getHostLogoSrc(
  hostId: string,
  themeMode?: HostThemeMode | null,
): string {
  return (
    (themeMode ? LOGO_BY_HOST_ID_AND_THEME[hostId]?.[themeMode] : undefined) ??
    LOGO_BY_HOST_ID[hostId] ??
    UNKNOWN_HOST_LOGO
  );
}

export const HOST_LOGO_OPTIONS = Object.entries(LOGO_BY_HOST_ID).map(
  ([id, logoSrc]) => ({
    id,
    logoSrc,
    logoSrcByTheme: LOGO_BY_HOST_ID_AND_THEME[id],
  }),
);

/**
 * Third-party brand hues, and deliberately NOT design-system role tokens.
 *
 * `AGENTS.md` keeps the MCPJam palette in `design-system/src/tokens.css` and
 * bans literal colors elsewhere — that rule governs *role* colors, the ones
 * that must track the theme. These are external brand facts, the same
 * category as the logo files they sit beside in this module and as the host
 * chrome literals in `scenario-composer-appearance.ts`: Slack's purple is
 * Slack's whether MCPJam is light, dark, or on a preset, so routing it
 * through a theme-tracking role token would be wrong, and publishing it into
 * the generated `DESIGN.md` front matter would claim it as ours.
 *
 * Only the tint's *backdrop* is themed, via the `var(--card)` mix below.
 *
 * Hosts whose mark is essentially black or white (ChatGPT, Codex, Cursor,
 * Copilot, Goose, Cline, Notion) have no usable brand hue to tint with — a
 * neutral gray keeps their circle reading neutral instead of arbitrarily
 * colored, which is what the design's near-neutral swatches show.
 */
const NEUTRAL_HOST_TINT = "#6E6E80";

const TINT_BY_HOST_ID: Record<string, string> = {
  mcpjam: "#E07856",
  claude: "#D97757",
  "claude-desktop": "#D97757",
  "claude-code": "#D97757",
  "claude-code-desktop": "#D97757",
  "claude-code-web": "#D97757",
  "claude-ios": "#D97757",
  "claude-android": "#D97757",
  chatgpt: NEUTRAL_HOST_TINT,
  "chatgpt-desktop": NEUTRAL_HOST_TINT,
  "chatgpt-ios": NEUTRAL_HOST_TINT,
  "chatgpt-android": NEUTRAL_HOST_TINT,
  "chatgpt-work": NEUTRAL_HOST_TINT,
  "chatgpt-work-desktop": NEUTRAL_HOST_TINT,
  codex: NEUTRAL_HOST_TINT,
  "codex-cli": NEUTRAL_HOST_TINT,
  mistral: "#FA520F",
  goose: NEUTRAL_HOST_TINT,
  slack: "#611F69",
  cursor: NEUTRAL_HOST_TINT,
  "cursor-cli": NEUTRAL_HOST_TINT,
  "github-copilot": NEUTRAL_HOST_TINT,
  "copilot-cli": NEUTRAL_HOST_TINT,
  copilot: NEUTRAL_HOST_TINT,
  vscode: "#0098FF",
  agentcore: "#FF9900",
  n8n: "#EA4B71",
  perplexity: "#20808D",
  cline: NEUTRAL_HOST_TINT,
  notion: NEUTRAL_HOST_TINT,
  grokbot: NEUTRAL_HOST_TINT,
  muse: NEUTRAL_HOST_TINT,
};

/**
 * A subtle circular backdrop for a host logo (the server card's support pill
 * stacks these). The host's brand hue is mixed into `--card` rather than
 * hardcoded per theme, so one value reads as a faint tint on the light card
 * and on the dark one. Unknown host ids fall back to the neutral gray.
 */
export function getHostTintBackground(hostId: string): string {
  const tint = TINT_BY_HOST_ID[hostId] ?? NEUTRAL_HOST_TINT;
  return `color-mix(in oklch, ${tint} 12%, var(--card))`;
}

// Evaluate card accents share a palette across variants of each client.
type HostGradient = Record<HostThemeMode, readonly [string, string]>;

const DEFAULT_HOST_GRADIENT: HostGradient = {
  light: ["#535c6a", "#687281"],
  dark: ["#989ca5", "#c4c8d0"],
};

const HOST_GRADIENTS = new Map<string, HostGradient>(Object.entries({
  claude: { light: ["#895548", "#86604a"], dark: ["#ba8c7a", "#d9b7a3"] },
  chatgpt: { light: ["#486a73", "#5a745f"], dark: ["#859fa5", "#b4c4b1"] },
  codex: { light: ["#4d5f99", "#7062a0"], dark: ["#8e9bcc", "#c3b6e0"] },
  agentcore: { light: ["#505f99", "#536d87"], dark: ["#909bcc", "#aec7dc"] },
  cline: { light: ["#515e6f", "#617385"], dark: ["#919ba7", "#b5c3d0"] },
  copilot: { light: ["#476598", "#805a82"], dark: ["#869dc9", "#c1aac8"] },
  cursor: { light: ["#585c65", "#6d7078"], dark: ["#93979e", "#c2c6cd"] },
  gemini: { light: ["#426790", "#725e94"], dark: ["#829fc3", "#c2b5d8"] },
  "copilot-cli": { light: ["#465e72", "#596f83"], dark: ["#879aaa", "#a9bed1"] },
  goose: { light: ["#535f68", "#69767c"], dark: ["#939ca3", "#c3ced0"] },
  grokbot: { light: ["#585c67", "#696e80"], dark: ["#94979e", "#c0c5d1"] },
  mcpjam: { light: ["#8b544a", "#895d49"], dark: ["#bd8c81", "#dbb69e"] },
  mistral: { light: ["#785c33", "#845c42"], dark: ["#b29a6c", "#dbb795"] },
  muse: { light: ["#4a60a0", "#526f8d"], dark: ["#849bcc", "#b1c4dc"] },
  n8n: { light: ["#8c4d68", "#8c5d70"], dark: ["#bc899b", "#d8aeba"] },
  notion: { light: ["#655d54", "#756d61"], dark: ["#9e988e", "#cbc3b5"] },
  opencode: { light: ["#555e63", "#6d7276"], dark: ["#93999d", "#c9cccd"] },
  perplexity: { light: ["#3e6a71", "#4e766f"], dark: ["#77a1a5", "#acc4c1"] },
  slack: { light: ["#77547e", "#766485"], dark: ["#a08caa", "#c7b8d2"] },
  vscode: { light: ["#42639b", "#476f86"], dark: ["#819cce", "#a6c5da"] },
} satisfies Record<string, HostGradient>));

const HOST_GRADIENT_ALIASES = new Map([
  ["claude-android", "claude"],
  ["claude-code", "claude"],
  ["claude-code-desktop", "claude"],
  ["claude-code-web", "claude"],
  ["claude-desktop", "claude"],
  ["claude-ios", "claude"],
  ["chatgpt-android", "chatgpt"],
  ["chatgpt-desktop", "chatgpt"],
  ["chatgpt-ios", "chatgpt"],
  ["chatgpt-work", "chatgpt"],
  ["chatgpt-work-desktop", "chatgpt"],
  ["codex-cli", "codex"],
  ["cursor-cli", "cursor"],
  ["github-copilot", "copilot-cli"],
]);

const DARK_HOST_ARTWORK = new Set(["cursor", "notion", "grokbot", "muse"]);

export function getHostCardAppearance(
  hostId: string | null,
  theme: HostThemeMode,
) {
  const id = hostId ? HOST_GRADIENT_ALIASES.get(hostId) ?? hostId : "";
  const [start, end] = (HOST_GRADIENTS.get(id) ?? DEFAULT_HOST_GRADIENT)[theme];
  const wash = `color-mix(in oklab, ${start} ${theme === "dark" ? 18 : 11}%, var(--card))`;
  return {
    summaryImage: `linear-gradient(116deg, ${wash}, var(--card) 67%)`,
    passImage: `linear-gradient(90deg in srgb, ${start}, ${end})`,
    needsLightTile: DARK_HOST_ARTWORK.has(id),
  };
}
