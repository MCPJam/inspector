/**
 * Node-safe host-template seeds for built-in MCPJam host presets.
 *
 * Historical origin: this was ported from the old inspector client template
 * adapter. It now remains in the SDK for CLI/dev fallback paths; normal product
 * host creation reads the backend-owned host catalog instead.
 *
 * Two deliberate edits vs the client source: the Vite `__APP_VERSION__`
 * The old Vite `__APP_VERSION__` constant is parametrized as
 * `opts.appVersion`, and UI `logoSrc` metadata is kept client-side.
 */

import {
  emptyHostConfigInputV2,
  type SeededHostConfigInput,
} from "./empty-input.js";
import {
  MCP_UI_EXTENSION_ID,
  MCP_UI_RESOURCE_MIME_TYPE,
} from "../../mcp-client-manager/capabilities.js";
import { XAA_MCP_EXTENSION } from "../../xaa/mcp-init.js";
import { MCP_SKILLS_EXTENSION_ID } from "../../mcp-client-manager/skills-dispatch.js";
import {
  MCPJAM_FONT_CSS,
  MCPJAM_PLATFORM,
  getMcpJamStyleVariables,
} from "./mcpjam-style.js";
import { getMistralStyleVariables } from "./mistral-style.js";
import { githubCopilotTemplate } from "./github-copilot.js";
import { getVscodeStyleVariables } from "./vscode-style.js";
import {
  GOOSE_FONT_CSS,
  GOOSE_HOST_STYLE_VARIABLES,
  GOOSE_PLATFORM,
} from "./goose-style.js";
import { MCP_APPS_NO_CLAIMS } from "../../host-compat/capabilities.js";
import { SLACK_FONT_CSS, getSlackStyleVariables } from "./slack-style.js";
import { CHATGPT_MODEL_CONTEXT_POLICY } from "./chatgpt-model-context-policy.js";
import { MCPJAM_EVENTS_EXTENSION_ID } from "../events-support.js";
import { MCPJAM_TRACE_CONTEXT_EXTENSION_ID } from "../trace-context-policy.js";
import { OPENCODE_TEMPLATE } from "./opencode-template.js";
import { claudeMobileTemplates } from "./claude-mobile-templates.js";
import { chatgptMobileTemplates } from "./chatgpt-mobile-templates.js";

type HostThemeMode = "light" | "dark";

/** Fallback when no appVersion is provided (only the mcpjam template reads it). */
const DEFAULT_SEED_APP_VERSION = "0.0.0";

// Verbatim from a real claude.ai ui/initialize response. Kept out of the
// template entry for readability. Updating these keeps the Claude template
// in lockstep with what real claude.ai publishes to MCP App views.
const CLAUDE_HOST_STYLE_VARIABLES: Record<string, string> = {
  "--color-background-primary":
    "light-dark(rgba(255, 255, 255, 1), rgba(48, 48, 46, 1))",
  "--color-background-secondary":
    "light-dark(rgba(245, 244, 237, 1), rgba(38, 38, 36, 1))",
  "--color-background-tertiary":
    "light-dark(rgba(250, 249, 245, 1), rgba(20, 20, 19, 1))",
  "--color-background-inverse":
    "light-dark(rgba(20, 20, 19, 1), rgba(250, 249, 245, 1))",
  "--color-background-ghost":
    "light-dark(rgba(255, 255, 255, 0), rgba(48, 48, 46, 0))",
  "--color-background-info":
    "light-dark(rgba(214, 228, 246, 1), rgba(37, 62, 95, 1))",
  "--color-background-danger":
    "light-dark(rgba(247, 236, 236, 1), rgba(96, 42, 40, 1))",
  "--color-background-success":
    "light-dark(rgba(233, 241, 220, 1), rgba(27, 70, 20, 1))",
  "--color-background-warning":
    "light-dark(rgba(246, 238, 223, 1), rgba(72, 58, 15, 1))",
  "--color-background-disabled":
    "light-dark(rgba(255, 255, 255, 0.5), rgba(48, 48, 46, 0.5))",
  "--color-text-primary":
    "light-dark(rgba(20, 20, 19, 1), rgba(250, 249, 245, 1))",
  "--color-text-secondary":
    "light-dark(rgba(61, 61, 58, 1), rgba(194, 192, 182, 1))",
  "--color-text-tertiary":
    "light-dark(rgba(115, 114, 108, 1), rgba(156, 154, 146, 1))",
  "--color-text-inverse":
    "light-dark(rgba(255, 255, 255, 1), rgba(20, 20, 19, 1))",
  "--color-text-ghost":
    "light-dark(rgba(115, 114, 108, 0.5), rgba(156, 154, 146, 0.5))",
  "--color-text-info":
    "light-dark(rgba(50, 102, 173, 1), rgba(128, 170, 221, 1))",
  "--color-text-danger":
    "light-dark(rgba(127, 44, 40, 1), rgba(238, 136, 132, 1))",
  "--color-text-success":
    "light-dark(rgba(38, 91, 25, 1), rgba(122, 185, 72, 1))",
  "--color-text-warning":
    "light-dark(rgba(90, 72, 21, 1), rgba(209, 160, 65, 1))",
  "--color-text-disabled":
    "light-dark(rgba(20, 20, 19, 0.5), rgba(250, 249, 245, 0.5))",
  "--color-border-primary":
    "light-dark(rgba(31, 30, 29, 0.4), rgba(222, 220, 209, 0.4))",
  "--color-border-secondary":
    "light-dark(rgba(31, 30, 29, 0.3), rgba(222, 220, 209, 0.3))",
  "--color-border-tertiary":
    "light-dark(rgba(31, 30, 29, 0.15), rgba(222, 220, 209, 0.15))",
  "--color-border-inverse":
    "light-dark(rgba(255, 255, 255, 0.3), rgba(20, 20, 19, 0.15))",
  "--color-border-ghost":
    "light-dark(rgba(31, 30, 29, 0), rgba(222, 220, 209, 0))",
  "--color-border-info":
    "light-dark(rgba(70, 130, 213, 1), rgba(70, 130, 213, 1))",
  "--color-border-danger":
    "light-dark(rgba(167, 61, 57, 1), rgba(205, 92, 88, 1))",
  "--color-border-success":
    "light-dark(rgba(67, 116, 38, 1), rgba(89, 145, 48, 1))",
  "--color-border-warning":
    "light-dark(rgba(128, 92, 31, 1), rgba(168, 120, 41, 1))",
  "--color-border-disabled":
    "light-dark(rgba(31, 30, 29, 0.1), rgba(222, 220, 209, 0.1))",
  "--color-ring-primary":
    "light-dark(rgba(20, 20, 19, 0.7), rgba(250, 249, 245, 0.7))",
  "--color-ring-secondary":
    "light-dark(rgba(61, 61, 58, 0.7), rgba(194, 192, 182, 0.7))",
  "--color-ring-inverse":
    "light-dark(rgba(255, 255, 255, 0.7), rgba(20, 20, 19, 0.7))",
  "--color-ring-info":
    "light-dark(rgba(50, 102, 173, 0.5), rgba(128, 170, 221, 0.5))",
  "--color-ring-danger":
    "light-dark(rgba(167, 61, 57, 0.5), rgba(205, 92, 88, 0.5))",
  "--color-ring-success":
    "light-dark(rgba(67, 116, 38, 0.5), rgba(89, 145, 48, 0.5))",
  "--color-ring-warning":
    "light-dark(rgba(128, 92, 31, 0.5), rgba(168, 120, 41, 0.5))",
  "--font-sans": "Anthropic Sans, sans-serif",
  "--font-mono": "ui-monospace, monospace",
  "--font-weight-normal": "400",
  "--font-weight-medium": "500",
  "--font-weight-semibold": "600",
  "--font-weight-bold": "700",
  "--font-text-xs-size": "12px",
  "--font-text-sm-size": "14px",
  "--font-text-md-size": "16px",
  "--font-text-lg-size": "20px",
  "--font-heading-xs-size": "12px",
  "--font-heading-sm-size": "14px",
  "--font-heading-md-size": "16px",
  "--font-heading-lg-size": "20px",
  "--font-heading-xl-size": "24px",
  "--font-heading-2xl-size": "28px",
  "--font-heading-3xl-size": "36px",
  "--font-text-xs-line-height": "1.4",
  "--font-text-sm-line-height": "1.4",
  "--font-text-md-line-height": "1.4",
  "--font-text-lg-line-height": "1.25",
  "--font-heading-xs-line-height": "1.4",
  "--font-heading-sm-line-height": "1.4",
  "--font-heading-md-line-height": "1.4",
  "--font-heading-lg-line-height": "1.25",
  "--font-heading-xl-line-height": "1.25",
  "--font-heading-2xl-line-height": "1.1",
  "--font-heading-3xl-line-height": "1",
  "--border-radius-xs": "4px",
  "--border-radius-sm": "6px",
  "--border-radius-md": "8px",
  "--border-radius-lg": "10px",
  "--border-radius-xl": "12px",
  "--border-radius-full": "9999px",
  "--border-width-regular": "0.5px",
  "--shadow-hairline": "0 1px 2px 0 rgba(0, 0, 0, 0.05)",
  "--shadow-sm":
    "0 1px 3px 0 rgba(0, 0, 0, 0.1), 0 1px 2px -1px rgba(0, 0, 0, 0.1)",
  "--shadow-md":
    "0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1)",
  "--shadow-lg":
    "0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -4px rgba(0, 0, 0, 0.1)",
};

// @font-face block claude.ai injects via hostContext.styles.css.fonts.
// Templates use `apps.sandbox.csp.mode: "declared"`, so font URLs load
// based on the resource's own `_meta.ui.csp` (font-src) declaration —
// no per-domain allowlist is set on the template. If a host operator
// wants to clamp font origins they should union assets.claude.ai into
// a renderer-layer baseline rather than re-introducing a `restrictTo`
// here (which intersects, not unions, and silently zeros out widgets).
const CLAUDE_FONTS_CSS = `
@font-face {
  font-family: "Anthropic Sans";
  src: url("https://assets.claude.ai/Fonts/AnthropicSans-Text-Regular-Static.otf") format("opentype");
  font-weight: 400;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "Anthropic Sans";
  src: url("https://assets.claude.ai/Fonts/AnthropicSans-Text-RegularItalic-Static.otf") format("opentype");
  font-weight: 400;
  font-style: italic;
  font-display: swap;
}
@font-face {
  font-family: "Anthropic Sans";
  src: url("https://assets.claude.ai/Fonts/AnthropicSans-Text-Medium-Static.otf") format("opentype");
  font-weight: 500;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "Anthropic Sans";
  src: url("https://assets.claude.ai/Fonts/AnthropicSans-Text-MediumItalic-Static.otf") format("opentype");
  font-weight: 500;
  font-style: italic;
  font-display: swap;
}
@font-face {
  font-family: "Anthropic Sans";
  src: url("https://assets.claude.ai/Fonts/AnthropicSans-Text-Semibold-Static.otf") format("opentype");
  font-weight: 600;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "Anthropic Sans";
  src: url("https://assets.claude.ai/Fonts/AnthropicSans-Text-SemiboldItalic-Static.otf") format("opentype");
  font-weight: 600;
  font-style: italic;
  font-display: swap;
}
@font-face {
  font-family: "Anthropic Sans";
  src: url("https://assets.claude.ai/Fonts/AnthropicSans-Text-Bold-Static.otf") format("opentype");
  font-weight: 700;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "Anthropic Sans";
  src: url("https://assets.claude.ai/Fonts/AnthropicSans-Text-BoldItalic-Static.otf") format("opentype");
  font-weight: 700;
  font-style: italic;
  font-display: swap;
}
`;

/**
 * Canonical list of built-in host-template ids — the single source of truth
 * reused by the SDK platform `create_host` operation, the server v1 route's
 * request validator, and the CLI `hosts templates` lister. Adding/removing a
 * template here keeps all three in lockstep (no per-layer enum to drift).
 */
export const HOST_TEMPLATE_IDS = [
  "mcpjam",
  "claude",
  "claude-desktop",
  "claude-code",
  "claude-code-desktop",
  "claude-code-web",
  "claude-ios",
  "claude-android",
  "chatgpt",
  "chatgpt-desktop",
  "chatgpt-ios",
  "chatgpt-android",
  "chatgpt-work",
  "chatgpt-work-desktop",
  "mistral",
  "goose",
  "slack",
  "cursor",
  "github-copilot",
  "copilot-cli",
  "cursor-cli",
  "codex",
  "codex-cli",
  "opencode",
  "copilot",
  "vscode",
  "agentcore",
  "n8n",
  "gemini",
  "perplexity",
  "cline",
  "notion",
  "muse",
  "grokbot",
] as const;

export type HostTemplateId = (typeof HOST_TEMPLATE_IDS)[number];

export interface SeedHostTemplateOptions {
  /**
   * Theme stamped into `hostContext.theme` (and for the MCPJam template,
   * threaded into `getMcpJamStyleVariables`) at creation time. Callers at
   * the host-creation seam pass MCPJam's current global `themeMode` so a
   * newly-created host opens matching the rest of the app instead of
   * defaulting to dark. Omitting it preserves the legacy "always dark"
   * behavior for callers that snapshot template defaults onto already-
   * existing surfaces (see `applyHostStyleToHostConfigInput`,
   * `applyHostDefaultsToPlayground`) where flipping to MCPJam's theme on
   * every brand-pill click would be a surprise.
   *
   * Codex currently pins dark, matching the backend catalog's probed host
   * row. Keep this option for callers that stamp other host templates.
   */
  theme?: HostThemeMode;
  /**
   * Version stamped into the mcpjam template's mcpProfile clientInfo/
   * hostInfo. The server passes its package version; the client passes the
   * Vite `__APP_VERSION__`. Only the mcpjam template reads it.
   */
  appVersion?: string;
}

const DEFAULT_SEED_THEME: HostThemeMode = "dark";

/**
 * Model pinned by the default ("mcpjam") template. A hosted catalog id in its
 * dotted spelling (`anthropic/claude-haiku-5.5`, not `…-5-5`), so a seeded
 * host is runnable on MCPJam-provided models without a picker round trip.
 * Consumers that seed a default host re-export this rather than repeating the
 * literal.
 */
export const DEFAULT_TEMPLATE_MODEL_ID = "anthropic/claude-haiku-5.5";

export interface HostTemplate {
  id: HostTemplateId;
  label: string;
  description: string;
  seed: (opts?: SeedHostTemplateOptions) => SeededHostConfigInput;
}

/**
 * Claude Code's native (non-MCP) tool surface, captured from a live
 * v2.1.176 session. These are the CLI's own harness tools — they never
 * cross the MCP wire, so they don't belong in `clientCapabilities`, and
 * no current host-config field can carry them (`builtInToolIds` is
 * validated against the backend built-in tool catalog; `computer` is the
 * Project Computers resource). Recorded verbatim so a future
 * computer-use / host-native-toolset feature can seed an honest Claude
 * Code environment instead of guessing. These are NOT wired into
 * `builtInToolIds` — when the "claude-code" template runs under
 * `harness: "claude-code"`, the real Claude Code runtime provides them from
 * inside the sandbox; this catalogue is documentation of that surface.
 */
export const CLAUDE_CODE_NATIVE_TOOLS = {
  /** Always loaded at session start. */
  topLevel: [
    { name: "Agent", description: "launch subagents" },
    {
      name: "AskUserQuestion",
      description: "ask the user a multiple-choice question",
    },
    { name: "Bash", description: "run shell commands" },
    { name: "Edit", description: "exact string replacement in a file" },
    {
      name: "Read",
      description: "read files (text, images, PDFs, notebooks)",
    },
    { name: "ScheduleWakeup", description: "schedule a /loop resume" },
    {
      name: "ShareOnboardingGuide",
      description: "upload/share ONBOARDING.md",
    },
    { name: "Skill", description: "invoke a skill" },
    {
      name: "ToolSearch",
      description: "fetch schemas for deferred tools",
    },
    {
      name: "Workflow",
      description: "run a multi-agent orchestration script",
    },
    { name: "Write", description: "write/overwrite a file" },
  ],
  /**
   * Deferred: names are known up front, but schemas must be loaded via
   * ToolSearch before calling.
   */
  deferred: {
    taskManagement: [
      "TaskCreate",
      "TaskGet",
      "TaskList",
      "TaskOutput",
      "TaskStop",
      "TaskUpdate",
      "Monitor",
    ],
    cronSchedulingTriggers: [
      "CronCreate",
      "CronDelete",
      "CronList",
      "RemoteTrigger",
      "PushNotification",
    ],
    planWorktreeMode: [
      "EnterPlanMode",
      "ExitPlanMode",
      "EnterWorktree",
      "ExitWorktree",
      "DesignSync",
    ],
    filesWeb: ["NotebookEdit", "WebFetch", "WebSearch"],
    mcpGeneric: ["ListMcpResourcesTool", "ReadMcpResourceTool"],
  },
} as const;

export const HOST_TEMPLATES: readonly HostTemplate[] = [
  {
    id: "mcpjam",
    label: "MCPJam",
    description: "SDK defaults with hosted Claude Haiku.",
    // Explicit `hostStyle: "mcpjam"` so the template doesn't silently
    // inherit the registry default — keeps MCPJam hosts visually distinct
    // from Claude even if the default ever drifts.
    seed: (opts) => {
      const base = emptyHostConfigInputV2({
        hostStyle: "mcpjam",
        modelId: DEFAULT_TEMPLATE_MODEL_ID,
      });
      const theme = opts?.theme ?? DEFAULT_SEED_THEME;
      // MCPJam is the "out of the box" default the rest of the product
      // assumes works for every UI Resource. Goal: advertise the
      // maximal SEP-1865 host-side surface so a view designed for any
      // real host (Claude, ChatGPT, Cursor, Copilot) lands here and runs
      // without degrading. Each entry below mirrors a spec-defined or
      // widely-shipped host capability:
      //   - experimental:    opt-in surface for forward-compat features
      //   - openLinks:       ui/open-link (spec §HostCapabilities.openLinks)
      //   - downloadFile:    real-world extension (Claude ships it)
      //   - serverTools:     ui-iframe → tools/call proxy
      //   - serverResources: ui-iframe → resources/read proxy
      //   - logging:         notifications/message
      //   - updateModelContext: text + image content (matches Claude)
      //   - message:         text content (ui/message)
      // The `listChanged: true` flags are intentionally omitted — the
      // renderer doesn't yet forward those notifications (see
      // MCPJAM_HOST_STYLE comment); advertising them would be dishonest
      // until the renderer-side gap is closed.
      base.hostCapabilitiesOverride = {
        experimental: {},
        openLinks: {},
        downloadFile: {},
        serverTools: {},
        serverResources: {},
        logging: {},
        updateModelContext: { text: {}, image: {} },
        message: { text: {} },
      };
      // Advertise MCP Enterprise-Managed Authorization support. The MCPJam
      // persona is the inspector's own client, which implements the full
      // XAA path (SSO assertion → ID-JAG → RAS token redemption), so the
      // declaration is honest here. Real-host templates deliberately stay
      // silent until those hosts ship support — the connect surfaces still
      // merge the extension at connect time for XAA-configured servers
      // regardless of the stored baseline. Spread keeps the SDK-default
      // MCP UI extension intact.
      base.clientCapabilities = {
        ...base.clientCapabilities,
        // MCPJam has both local and hosted bridges for form and URL
        // elicitation. URL mode is narrowed or rejected on legacy protocol
        // connections, so this only declares modes the active bridge can
        // safely handle.
        elicitation: { form: {}, url: {} },
        extensions: {
          ...(base.clientCapabilities.extensions as Record<string, unknown>),
          [XAA_MCP_EXTENSION]: {},
          // Skills over MCP. MCPJam ships the fulfiller (skills/list,
          // skills/get and digest-checked reads), so it declares it, as the
          // backend MCPJam template does.
          [MCP_SKILLS_EXTENSION_ID]: {},
        },
      };
      // Per-resource hostContext for MCPJam's own house chrome. Style
      // variables come straight from the design-system tokens that
      // `client/src/index.css` imports via `@mcpjam/design-system`, so
      // a widget rendered in an MCPJam-styled host sees the same
      // surfaces/text/border tokens as the inspector itself. The theme
      // value below also threads into `getMcpJamStyleVariables(theme)` —
      // MCPJam's variables are JS-resolved (not CSS `light-dark()`), so
      // both need to flip together.
      // MCPJAM_FONT_CSS is empty (system font stack, no @font-face), so
      // `styles.css` is omitted entirely.
      base.hostContext = {
        theme,
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen", "pip"],
        containerDimensions: { width: 720, maxHeight: 5000 },
        locale: "en-US",
        timeZone: "America/Los_Angeles",
        userAgent: "mcpjam-inspector",
        platform: MCPJAM_PLATFORM,
        deviceCapabilities: { touch: false, hover: true },
        safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
        styles: {
          variables: getMcpJamStyleVariables(theme),
          ...(MCPJAM_FONT_CSS ? { css: { fonts: MCPJAM_FONT_CSS } } : {}),
        },
      };
      // Pin the inspector's identity in MCP `initialize.clientInfo`.
      // Without this, MCPClientManager falls through `defaultClientName`
      // (unset on the inspector's manager — see server/app.ts) all the
      // way to `serverId`, leaking the Convex doc id (e.g.
      // "mn73t86710zsv32exj7j4mxnbs86s52s") as the client name.
      // `(opts?.appVersion ?? DEFAULT_SEED_APP_VERSION)` is the same Vite build constant
      // mcp-apps-renderer.tsx uses for hostInfo.version, so the
      // inspector's MCP-side and Apps-side identities stay in lockstep.
      base.mcpProfile = {
        profileVersion: 1,
        // The MCP Events delivery modes this client receives (MCPJam policy,
        // never sent to a server). MCPJam's own client receives every mode.
        extensions: {
          [MCPJAM_EVENTS_EXTENSION_ID]: {
            poll: true,
            push: true,
            webhook: true,
          },
          // MCPJam's engines send `traceparent` on its tool calls while
          // MCPJAM_TRACE_CONTEXT_ENABLED is on: it emulates no product.
          [MCPJAM_TRACE_CONTEXT_EXTENSION_ID]: { toolCalls: true },
        },
        initialize: {
          clientInfo: {
            name: "mcpjam-inspector",
            version: opts?.appVersion ?? DEFAULT_SEED_APP_VERSION,
          },
        },
        apps: {
          // MCP Apps extension: hostInfo sent to the View iframe in
          // `ui/initialize`. Views that branch on hostInfo.name === "MCPJam"
          // (e.g. dev-tool-aware widgets) need this to identify the host.
          uiInitialize: {
            hostInfo: {
              name: "MCPJam",
              version: opts?.appVersion ?? DEFAULT_SEED_APP_VERSION,
            },
          },
          // Vendor compat-runtime shims the inspector injects into widget
          // HTML before sandboxing. MCPJam intentionally exposes
          // `window.openai` (OpenAI Apps SDK surface) so developers can
          // debug Apps-SDK widgets here without swapping to the ChatGPT
          // template. Stamped explicitly on the template (rather than
          // relying on the host style preset fallback) so the JSON in the
          // Apps Extension tab surfaces the field on day one and the
          // "window.openai" injected-globals chip reads as user-owned,
          // not "(from preset)".
          compatRuntime: { openaiApps: true },
          sandbox: {
            csp: {
              // Honor the view's declared `_meta.ui.csp` as-is. MCPJam is
              // a dev tool — narrowing host-side would silently drop a
              // developer's outbound calls and look like "my widget is
              // broken" when it's actually MCPJam intersecting the
              // allowlist to empty. Production hosts (Claude / ChatGPT /
              // Cursor) ship a `restrictTo` allowlist for end-user safety;
              // the inspector explicitly does not, so developers can debug
              // against any origin their view declares.
              mode: "declared",
            },
            permissions: {
              // Grant every SEP-1865 permission so any widget that
              // declares `_meta.ui.permissions` in good faith gets what
              // it asks for. Resource declaration is still the ceiling
              // (resolver intersects), so granting extras here is safe —
              // an unused grant is a no-op, an unanticipated denial
              // silently breaks features.
              mode: "custom",
              allow: {
                camera: true,
                microphone: true,
                geolocation: true,
                clipboardWrite: true,
              },
            },
          },
        },
      };
      return base;
    },
  },
  {
    id: "claude",
    label: "Claude",
    description: "Anthropic-style host.",
    seed: (opts) => {
      const base = emptyHostConfigInputV2({
        hostStyle: "claude",
        // Canonical id (anthropic/<slug>) so the chat-composer model
        // picker resolves it. Bare "claude-sonnet-4-5" never matched a
        // SUPPORTED_MODELS entry → silently fell back to default.
        // Haiku 4.5 is in MCPJAM_GUEST_ALLOWED_MODEL_IDS, so guests
        // pick it without an Anthropic key.
        modelId: "anthropic/claude-haiku-5.5",
        temperature: 1.0,
        requireToolApproval: false,
      });
      // Claude's default Tool access mode is Auto, represented by omission.
      delete base.progressiveToolDiscovery;
      const theme = opts?.theme ?? DEFAULT_SEED_THEME;
      // clientCapabilities: Real claude.ai publishes only the SDK-default
      // MCP UI extension (no `experimental` flag). emptyHostConfigInputV2
      // already seeds that, so no override needed here — distinct from
      // the ChatGPT template, which adds `experimental.openai/visibility`.
      //
      // Override the preset advertise to match what real claude.ai
      // publishes in ui/initialize. `sandbox` is intentionally omitted —
      // the canonicalizer strips it from the override (sandbox is per-
      // resource at runtime per SEP-1865; see mcpProfile.apps.sandbox).
      // listChanged is advertised here even though the inspector's
      // renderer doesn't currently forward those notifications (see
      // host-styles/built-ins.ts:33–37) — kept faithful to real Claude
      // so apps that gate on it can detect the host. Resolving the
      // renderer gap is a separate enforcement-side fix.
      base.hostCapabilitiesOverride = {
        openLinks: {},
        downloadFile: {},
        serverTools: { listChanged: true },
        serverResources: { listChanged: true },
        logging: {},
        updateModelContext: { text: {}, image: {} },
        message: { text: {} },
      };
      // Per-resource environment context claude.ai exposes to MCP apps.
      // Skips `toolInfo` (per-invocation, fills at runtime).
      // `containerDimensions` is verbatim from claude.ai — clean policy
      // values (720px wide chat column, 5000px height cap). Per SEP-1865,
      // Views interpret `width: 720` as "fill your container with width:
      // 100vw" intent, not a literal claim about the inspector's iframe
      // width; widgets render at whatever the iframe is, the value
      // communicates Claude's layout policy.
      base.hostContext = {
        theme,
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen"],
        containerDimensions: { width: 720, maxHeight: 5000 },
        locale: "en-US",
        timeZone: "America/Los_Angeles",
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36",
        platform: "web",
        deviceCapabilities: { touch: false, hover: true },
        // The 2026-09-02 capture reports a uniform 12px inset on every edge;
        // the widget iframe is inset from its card rather than flush to it.
        safeAreaInsets: { top: 12, right: 12, bottom: 12, left: 12 },
        // SEP-1865 hostContext.styles. Anthropic Sans @font-face URLs
        // require `assets.claude.ai` in apps.sandbox.csp.resourceDomains
        // (set below). Variables use CSS `light-dark()` so they pick the
        // right side based on the iframe's `color-scheme` — no JS-side
        // theme threading required here.
        styles: {
          variables: CLAUDE_HOST_STYLE_VARIABLES,
          css: { fonts: CLAUDE_FONTS_CSS },
        },
      };
      base.mcpProfile = {
        profileVersion: 1,
        // Probed 2026-08-26 on the 2026-07-28 `server/discover` lane: Claude
        // followed `nextCursor` and fetched page two of tools/list.
        paginationTraversal: "full",
        //
        // Mid-session sign-in: from Anthropic's PUBLISHED connector docs, not
        // a probe (no manual measurement pass has happened yet). Claude starts
        // sign-in from a 401 carrying `WWW-Authenticate: Bearer`, the same
        // value the backend host catalog ships. Everything else stays absent:
        // the 401 action is `prompt`, and the `_meta` challenge is not honored.
        unauthorizedChallengeTrigger: "bearer-header",
        mcpProtocolVersion: "auto",
        mrtrModes: {
          requestState: false,
          elicitation: false,
        },
        initialize: {
          supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
          // Base MCP protocol: clientInfo sent to MCP servers during
          // `initialize`. Matches what real claude.ai publishes.
          clientInfo: { name: "claude-ai", version: "0.1.0" },
        },
        apps: {
          // MCP Apps extension: hostInfo sent to the View iframe in
          // `ui/initialize`. Apps that branch on `hostInfo.name === "Claude"`
          // need this to take that path.
          uiInitialize: {
            hostInfo: { name: "Claude", version: "1.0.0" },
          },
          sandbox: {
            csp: {
              // Honor the view's declared `_meta.ui.csp` as-is — no
              // host-side `restrictTo`. SEP-1865 makes restrictTo an
              // intersection with what the view declares, so any
              // hardcoded allowlist here can only narrow widgets, never
              // help them. Production hosts (real claude.ai) DO publish
              // a captured set (anthropic / openai / jsdelivr) — but
              // mirroring that here propagates a widget-breaking default
              // (e.g. esm.sh-loading views go silent) without giving
              // users any protection MCPJam itself owns. Users who want
              // to model the production allowlist can add it explicitly
              // in the editor; absence here means "trust the view".
              mode: "declared",
              // cspDirectives — verbatim from a live claude.ai inner-iframe
              // response CSP header (captured 2026-05-18 via DevTools →
              // Network → Response Headers). These layer on top of
              // SEP-1865's restrictive baseline via the union merge in
              // buildCSP (sandbox-proxy.html). Tokens already in the
              // baseline (`'unsafe-inline'` for script-src/style-src,
              // `data:`/`blob:` for img/font/media) are omitted to keep
              // the data set minimal — the merge dedupes regardless.
              //
              // 'unsafe-eval' enables `eval()` / `new Function()` — real
              // Claude allows this; widgets relying on runtime-compiled
              // templating (Handlebars, Vue full build, etc.) work here
              // but break in hosts that don't grant it.
              //
              // `assets.claude.ai` is added by Claude itself (NOT in
              // advertised metadata): it shows up in the App's
              // `resource-src` without being declared. `esm.sh` is not:
              // the prober loaded it undeclared inside claude.ai and Claude
              // Desktop, and Claude's CSP blocked every load, so it is not
              // listed here.
              cspDirectives: {
                "script-src": [
                  "'self'",
                  "'unsafe-eval'",
                  "https://assets.claude.ai",
                ],
                "style-src": ["'self'", "https://assets.claude.ai"],
                "img-src": ["'self'", "https://assets.claude.ai"],
                "connect-src": ["'self'"],
                "font-src": ["'self'", "https://assets.claude.ai"],
                "media-src": ["'self'", "https://assets.claude.ai"],
                "worker-src": ["'self'", "blob:", "https://assets.claude.ai"],
                "frame-src": ["'self'"],
                "base-uri": ["'self'"],
                "form-action": ["'self'"],
              },
            },
            permissions: {
              mode: "custom",
              allow: { clipboardWrite: true },
            },
            // sandboxAttrs — from live capture of real claude.ai's outer
            // and inner iframes (both carry `allow-scripts allow-same-origin
            // allow-forms`). The first two are spec-mandated; `allow-forms`
            // is the host's addition so `<form>` POSTs work inside widgets.
            sandboxAttrs: ["allow-forms"],
            // Prober runs in claude.ai and Claude Desktop: the
            // App has a real `<hash>.claudemcpcontent.com` origin, because
            // Claude loads its sandbox page with `stable-origin=true`.
            // Without that flag the page mounts an opaque `srcdoc` frame.
            sameOriginAppIframe: true,
            // allowFeatures — non-spec Permissions Policy entries on the
            // OUTER iframe. Claude's outer grants `fullscreen *; clipboard-
            // write *`; clipboard-write is the spec permission (lives in
            // `permissions.allow` above), fullscreen is the non-spec extra
            // captured here. The inner iframe trims fullscreen out (see
            // sandbox-proxy.html: inner gets spec-4 only), matching real
            // claude.ai's outer-grants / inner-trims pattern.
            allowFeatures: { fullscreen: "*" },
            // All three browser storage APIs were readable and writable from
            // inside the widget sandbox. Not an MCP concept — the MCP Apps
            // spec says nothing about storage.
            browserStorage: {
              localStorage: true,
              sessionStorage: true,
              indexedDB: true,
            },
          },
          mcpAppsOverrides: {
            // The 2026-09-02 capture reports a uniform 12px inset on every edge.
            safeAreaInsets: true,
            availableDisplayModes: ["inline", "fullscreen"],
            toolInputPartial: true,
            hostContextChanged: true,
            resourceTeardown: true,
            toolInfo: true,
            openLinks: true,
            serverTools: true,
            serverResources: true,
            logging: true,
            updateModelContext: true,
            message: true,
            sandboxPermissions: true,
            // From Claude's embedded-sites doc, not a probe: the origins a
            // view declares in `_meta.ui.csp.frameDomains` load once a
            // Verified listing or the user allows them
            // (https://claude.com/docs/connectors/building/mcp-apps/embedded-sites).
            cspFrameDomains: true,
            // Claude advertises baseUriDomains and then blocks the origins it
            // declared there, so it is not usable.
            cspBaseUriDomains: false,
            cspConnectDomains: {
              fetch: true,
              xhr: true,
              websocket: true,
            },
            cspResourceDomains: {
              script: true,
              stylesheet: true,
              image: true,
              font: true,
              media: true,
            },
            resourceCacheTtl: true,
            // A widget-initiated tools/call came back with all five
            // ContentBlock kinds unchanged and `structuredContent` intact.
            toolResult: {
              structuredContent: true,
              content: {
                text: true,
                image: true,
                audio: true,
                resource: true,
                resourceLink: true,
              },
            },
            resourcePrefersBorder: true,
            downloadFile: true,
            requestTeardown: false,
            widgetDisplayModeRequests: "accept",
          },
        },
      };
      return base;
    },
  },
  // Claude Desktop — the Electron app. Distinct from the `claude` entry above,
  // which is claude.ai in a browser. Probed 2026-09-03; everything matched the
  // web app except display modes, toolInfo, safe-area insets, platform, width
  // and user agent. Style variables and fonts are shared verbatim.
  {
    id: "claude-desktop",
    label: "Claude Desktop",
    description: "Anthropic-style host, Electron desktop app.",
    seed: (opts) => {
      const base = emptyHostConfigInputV2({
        hostStyle: "claude-desktop",
        // Canonical id (anthropic/<slug>) so the chat-composer model
        // picker resolves it. Bare "claude-sonnet-4-5" never matched a
        // SUPPORTED_MODELS entry → silently fell back to default.
        // Haiku 4.5 is in MCPJAM_GUEST_ALLOWED_MODEL_IDS, so guests
        // pick it without an Anthropic key.
        modelId: "anthropic/claude-haiku-5.5",
        temperature: 1.0,
        requireToolApproval: false,
      });
      // Claude Desktop shares Claude's default Auto tool access mode.
      delete base.progressiveToolDiscovery;
      const theme = opts?.theme ?? DEFAULT_SEED_THEME;
      // clientCapabilities: Real claude.ai publishes only the SDK-default
      // MCP UI extension (no `experimental` flag). emptyHostConfigInputV2
      // already seeds that, so no override needed here — distinct from
      // the ChatGPT template, which adds `experimental.openai/visibility`.
      //
      // Override the preset advertise to match what real claude.ai
      // publishes in ui/initialize. `sandbox` is intentionally omitted —
      // the canonicalizer strips it from the override (sandbox is per-
      // resource at runtime per SEP-1865; see mcpProfile.apps.sandbox).
      // listChanged is advertised here even though the inspector's
      // renderer doesn't currently forward those notifications (see
      // host-styles/built-ins.ts:33–37) — kept faithful to real Claude
      // so apps that gate on it can detect the host. Resolving the
      // renderer gap is a separate enforcement-side fix.
      // Desktop 6.28899.6 does not advertise `downloadFile`.
      base.hostCapabilitiesOverride = {
        openLinks: {},
        serverTools: { listChanged: true },
        serverResources: { listChanged: true },
        logging: {},
        updateModelContext: { text: {}, image: {} },
        message: { text: {} },
      };
      // Per-resource environment context claude.ai exposes to MCP apps.
      // Skips `toolInfo` (per-invocation, fills at runtime).
      // `containerDimensions` is verbatim from claude.ai — clean policy
      // values (720px wide chat column, 5000px height cap). Per SEP-1865,
      // Views interpret `width: 768` as "fill your container with width:
      // 100vw" intent, not a literal claim about the inspector's iframe
      // width; widgets render at whatever the iframe is, the value
      // communicates Claude's layout policy.
      base.hostContext = {
        theme,
        displayMode: "inline",
        // Correction from the latest sweep: Desktop now advertises
        // fullscreen too, same as the web app.
        availableDisplayModes: ["inline", "fullscreen"],
        containerDimensions: { width: 768, maxHeight: 5000 },
        locale: "en-US",
        timeZone: "America/Los_Angeles",
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Claude/5.1231.2 Chrome/156.0.8078.75 Electron/45.2.1 Safari/537.36",
        platform: "desktop",
        deviceCapabilities: { touch: false, hover: true },
        // A uniform 12px inset on every edge, same as the web app.
        safeAreaInsets: { top: 12, right: 12, bottom: 12, left: 12 },
        // SEP-1865 hostContext.styles. Anthropic Sans @font-face URLs
        // require `assets.claude.ai` in apps.sandbox.csp.resourceDomains
        // (set below). Variables use CSS `light-dark()` so they pick the
        // right side based on the iframe's `color-scheme` — no JS-side
        // theme threading required here.
        styles: {
          variables: CLAUDE_HOST_STYLE_VARIABLES,
          css: { fonts: CLAUDE_FONTS_CSS },
        },
      };
      base.mcpProfile = {
        profileVersion: 1,
        // Probed 2026-08-26 on the 2026-07-28 `server/discover` lane: Claude
        // followed `nextCursor` and fetched page two of tools/list.
        paginationTraversal: "full",
        //
        // Mid-session sign-in: from Anthropic's PUBLISHED connector docs, not
        // a probe (no manual measurement pass has happened yet). Claude starts
        // sign-in from a 401 carrying `WWW-Authenticate: Bearer`, the same
        // value the backend host catalog ships. Everything else stays absent:
        // the 401 action is `prompt`, and the `_meta` challenge is not honored.
        unauthorizedChallengeTrigger: "bearer-header",
        mcpProtocolVersion: "auto",
        mrtrModes: {
          requestState: false,
          elicitation: false,
        },
        initialize: {
          supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
          // Base MCP protocol: clientInfo sent to MCP servers during
          // `initialize`. Matches what real claude.ai publishes.
          clientInfo: { name: "claude-ai", version: "0.1.0" },
        },
        apps: {
          // MCP Apps extension: hostInfo sent to the View iframe in
          // `ui/initialize`. Apps that branch on `hostInfo.name === "Claude"`
          // need this to take that path.
          uiInitialize: {
            hostInfo: { name: "Claude", version: "1.0.0" },
          },
          sandbox: {
            csp: {
              // Honor the view's declared `_meta.ui.csp` as-is — no
              // host-side `restrictTo`. SEP-1865 makes restrictTo an
              // intersection with what the view declares, so any
              // hardcoded allowlist here can only narrow widgets, never
              // help them. Production hosts (real claude.ai) DO publish
              // a captured set (anthropic / openai / jsdelivr) — but
              // mirroring that here propagates a widget-breaking default
              // (e.g. esm.sh-loading views go silent) without giving
              // users any protection MCPJam itself owns. Users who want
              // to model the production allowlist can add it explicitly
              // in the editor; absence here means "trust the view".
              mode: "declared",
              // cspDirectives — verbatim from a live claude.ai inner-iframe
              // response CSP header (captured 2026-05-18 via DevTools →
              // Network → Response Headers). These layer on top of
              // SEP-1865's restrictive baseline via the union merge in
              // buildCSP (sandbox-proxy.html). Tokens already in the
              // baseline (`'unsafe-inline'` for script-src/style-src,
              // `data:`/`blob:` for img/font/media) are omitted to keep
              // the data set minimal — the merge dedupes regardless.
              //
              // 'unsafe-eval' enables `eval()` / `new Function()` — real
              // Claude allows this; widgets relying on runtime-compiled
              // templating (Handlebars, Vue full build, etc.) work here
              // but break in hosts that don't grant it.
              //
              // `assets.claude.ai` is added by Claude itself (NOT in
              // advertised metadata): it shows up in the App's
              // `resource-src` without being declared. `esm.sh` is not:
              // the prober loaded it undeclared inside claude.ai and Claude
              // Desktop, and Claude's CSP blocked every load, so it is not
              // listed here.
              cspDirectives: {
                "script-src": [
                  "'self'",
                  "'unsafe-eval'",
                  "https://assets.claude.ai",
                ],
                "style-src": ["'self'", "https://assets.claude.ai"],
                "img-src": ["'self'", "https://assets.claude.ai"],
                "connect-src": ["'self'"],
                "font-src": ["'self'", "https://assets.claude.ai"],
                "media-src": ["'self'", "https://assets.claude.ai"],
                "worker-src": ["'self'", "blob:", "https://assets.claude.ai"],
                "frame-src": ["'self'"],
                "base-uri": ["'self'"],
                "form-action": ["'self'"],
              },
            },
            // 6.28899.6 (Windows): microphone and clipboardWrite
            // are advertised but read `denied` in the View, and a real
            // `writeText` failed.
            permissions: { mode: "deny-all" },
            // sandboxAttrs — from live capture of real claude.ai's outer
            // and inner iframes (both carry `allow-scripts allow-same-origin
            // allow-forms`). The first two are spec-mandated; `allow-forms`
            // is the host's addition so `<form>` POSTs work inside widgets.
            sandboxAttrs: ["allow-forms"],
            // Prober runs in claude.ai and Claude Desktop: the
            // App has a real `<hash>.claudemcpcontent.com` origin, because
            // Claude loads its sandbox page with `stable-origin=true`.
            // Without that flag the page mounts an opaque `srcdoc` frame.
            sameOriginAppIframe: true,
            // allowFeatures — non-spec Permissions Policy entries on the
            // OUTER iframe. Claude's outer grants `fullscreen *; clipboard-
            // write *`; clipboard-write is the spec permission (lives in
            // `permissions.allow` above), fullscreen is the non-spec extra
            // captured here. The inner iframe trims fullscreen out (see
            // sandbox-proxy.html: inner gets spec-4 only), matching real
            // claude.ai's outer-grants / inner-trims pattern.
            allowFeatures: { fullscreen: "*" },
            // All three browser storage APIs were readable and writable from
            // inside the widget sandbox. Not an MCP concept — the MCP Apps
            // spec says nothing about storage.
            browserStorage: {
              localStorage: true,
              sessionStorage: true,
              indexedDB: true,
            },
          },
          mcpAppsOverrides: {
            // Desktop sends `hostContext.safeAreaInsets`.
            safeAreaInsets: true,
            // Correction from the latest sweep: fullscreen is advertised too.
            availableDisplayModes: ["inline", "fullscreen"],
            // `toolInputPartial` is deliberately absent, not false: the
            // capture carried no `tool-input-partial`, but that notification
            // only fires while arguments stream and the probe tool takes none.
            hostContextChanged: true,
            resourceTeardown: true,
            // `hostContext.toolInfo` is present, as on the web app.
            toolInfo: true,
            openLinks: true,
            serverTools: true,
            serverResources: true,
            logging: true,
            updateModelContext: true,
            message: true,
            sandboxPermissions: true,
            // From Claude's embedded-sites doc, not a probe: the origins a
            // view declares in `_meta.ui.csp.frameDomains` load once a
            // Verified listing or the user allows them
            // (https://claude.com/docs/connectors/building/mcp-apps/embedded-sites).
            cspFrameDomains: true,
            // Claude advertises baseUriDomains and then blocks the origins it
            // declared there, so it is not usable.
            cspBaseUriDomains: false,
            cspConnectDomains: {
              fetch: true,
              xhr: true,
              websocket: true,
            },
            cspResourceDomains: {
              script: true,
              stylesheet: true,
              image: true,
              font: true,
              media: true,
            },
            resourceCacheTtl: true,
            // A widget-initiated tools/call came back with all five
            // ContentBlock kinds unchanged and `structuredContent` intact.
            toolResult: {
              structuredContent: true,
              content: {
                text: true,
                image: true,
                audio: true,
                resource: true,
                resourceLink: true,
              },
            },
            resourcePrefersBorder: true,
            // 6.28899.6 does not advertise `downloadFile`.
            downloadFile: false,
            requestTeardown: false,
            widgetDisplayModeRequests: "accept",
          },
        },
      };
      return base;
    },
  },
  {
    id: "claude-code",
    label: "Claude Code",
    description:
      "Anthropic's coding CLI. Roots + form elicitation, no widget rendering.",
    seed: () => {
      const base = emptyHostConfigInputV2({
        // Dedicated Claude Code skin (CLAUDE_CODE_HOST_STYLE in
        // client-styles/built-ins.ts) — borrows Claude's chat surface but
        // ships its own brand logo and a CLI spinner thinking indicator
        // instead of the claude.ai mascot.
        hostStyle: "claude-code",
        // Same guest-allowed Anthropic model rationale as the Claude
        // template — the real CLI's model choice never crosses the MCP
        // wire, so this is a product default, not probe data.
        modelId: "anthropic/claude-haiku-5.5",
        temperature: 1.0,
        // New clients ask before a tool runs; saved clients keep theirs.
        requireToolApproval: true,
        // Run the REAL Claude Code runtime (the @ai-sdk/harness-claude-code
        // adapter) instead of MCPJam's emulated engine. The harness executes
        // inside an attached personal computer, so seed one too — the backend
        // enforces the `harness ⇒ computer` invariant on write.
        harness: "claude-code",
        computer: { kind: "personal" },
        // MCPJam's outer limit, the only explicit timeout native forwarding
        // admits.
        connectionDefaults: { headers: {}, requestTimeout: 300_000 },
      });
      // The handshake of the CLI MCPJam runs, Claude Code 2.1.290 (the
      // Inspector's `CLAUDE_CODE_NATIVE_CLIENT`), so a forwarded turn and a
      // bridged one show a server the same client. The catalog probe of
      // 2.1.310 also sent URL elicitation and the Tasks extension; they come
      // back when the pinned CLI is measured with them. No UI extension, so
      // this replaces the SDK default rather than spreading on top of it.
      base.clientCapabilities = {
        elicitation: { form: {} },
        roots: { listChanged: true },
      };
      // Records Claude Code's default. The native harness owns discovery and
      // the orchestrator disables MCPJam's meta-tools for harness turns.
      base.progressiveToolDiscovery = true;
      // CLI client: no widget rendering, so `hostContext` stays the
      // empty object.
      //
      // Zero out the host-side app advertise. We reuse `hostStyle:
      // "claude"` for Anthropic chrome, but the Claude style's preset
      // advertises claude.ai's full app surface (openLinks, serverTools,
      // serverResources, logging, …) — none of which Claude Code has,
      // since it renders no MCP Apps. `{}` is the explicit "advertise
      // nothing" override (resolveEffectiveHostCapabilities treats `{}`
      // distinctly from `undefined`/preset-inherit), so the Apps tab
      // honestly shows an empty hostCapabilities for the CLI instead of
      // inheriting Claude's. None of this was in the probe — the CLI
      // returned no ui/initialize snapshot at all.
      base.hostCapabilitiesOverride = {};
      //
      // The CLI's native harness toolset (Bash/Read/Write/etc.) is NOT seeded
      // into `builtInToolIds` — under `harness: "claude-code"` those tools come
      // from the real Claude Code runtime inside the sandbox, not MCPJam's
      // built-in tool registry. CLAUDE_CODE_NATIVE_TOOLS above remains the
      // documented catalogue of what that runtime exposes.
      base.mcpProfile = {
        profileVersion: 1,
        // The 2026-09-03 capture, on the 2026-07-28 `server/discover` lane:
        // followed `nextCursor` to page two of tools/list, and opened
        // `subscriptions/listen` — which is how a client listens on that lane,
        // so the absent standalone GET SSE stream is correct rather than a
        // miss. 2026-09-29: list_changed was delivered on that listen stream
        // and Claude Code re-issued tools/list 136 ms later.
        paginationTraversal: "full",
        toolListChanged: { listens: true, refetches: true },
        // Mid-session sign-in: from Claude Code's PUBLISHED behavior, not a
        // probe (no manual measurement pass has happened yet). On a 401 it
        // tells the model to run `/mcp` to authenticate, and neither starts
        // sign-in nor retries the call itself (`notify`). Like the Claude
        // connectors, only a 401 carrying `WWW-Authenticate: Bearer` counts as
        // a challenge. The `_meta` challenge stays absent (not honored).
        unauthorizedChallenge: "notify",
        unauthorizedChallengeTrigger: "bearer-header",
        initialize: {
          supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
          // The probed identity, at the version MCPJam runs. `title` /
          // `description` / `websiteUrl` land in the pass-through
          // `Record<string, unknown>` per host-config-v2.
          clientInfo: {
            name: "claude-code",
            title: "Claude Code",
            version: "2.1.290",
            description: "Anthropic's agentic coding tool",
            websiteUrl: "https://claude.com/claude-code",
          },
        },
      };
      return base;
    },
  },
  {
    id: "claude-code-desktop",
    label: "Claude Code Desktop",
    description:
      "Claude Code in the Claude desktop app. Claude Desktop's widget host.",
    seed: (opts) => {
      const base = emptyHostConfigInputV2({
        hostStyle: "claude-code-desktop",
        modelId: "anthropic/claude-haiku-5.5",
        temperature: 1.0,
        requireToolApproval: false,
        // Claude Code's documented default, as on the claude-code template.
        progressiveToolDiscovery: true,
      });
      const theme = opts?.theme ?? DEFAULT_SEED_THEME;
      // Its connectors use Claude Desktop's stack, not the Claude Code CLI:
      // the handshake is `claude-ai` 0.1.0 with form and URL elicitation and
      // the MCP UI extension.
      base.clientCapabilities = {
        elicitation: { form: {}, url: {} },
        extensions: {
          [MCP_UI_EXTENSION_ID]: { mimeTypes: [MCP_UI_RESOURCE_MIME_TYPE] },
        },
      };
      // Claude Desktop's `ui/initialize` advertise without `downloadFile`.
      base.hostCapabilitiesOverride = {
        openLinks: {},
        serverTools: { listChanged: true },
        serverResources: { listChanged: true },
        logging: {},
        updateModelContext: { text: {}, image: {} },
        message: { text: {} },
      };
      base.hostContext = {
        theme,
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen"],
        containerDimensions: { width: 768, maxHeight: 5000 },
        locale: "en-US",
        timeZone: "America/Los_Angeles",
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Claude/3.6556.2 Chrome/152.0.7977.167 Electron/44.9.3 Safari/537.36",
        platform: "desktop",
        deviceCapabilities: { touch: false, hover: true },
        // Sent, all four 0; Claude Desktop sends 12.
        safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
        styles: {
          variables: CLAUDE_HOST_STYLE_VARIABLES,
          css: { fonts: CLAUDE_FONTS_CSS },
        },
      };
      base.mcpProfile = {
        profileVersion: 1,
        // Same connector stack as Claude Desktop, so the same documented
        // rule: only a 401 with `WWW-Authenticate: Bearer` starts sign-in.
        unauthorizedChallengeTrigger: "bearer-header",
        mcpProtocolVersion: "auto",
        initialize: {
          supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
          clientInfo: { name: "claude-ai", version: "0.1.0" },
        },
        apps: {
          uiInitialize: {
            hostInfo: { name: "Claude", version: "1.0.0" },
          },
          sandbox: {
            csp: {
              mode: "declared",
              // Claude Desktop's baseline: every CSP verdict matches it.
              cspDirectives: {
                "script-src": [
                  "'self'",
                  "'unsafe-eval'",
                  "https://assets.claude.ai",
                ],
                "style-src": ["'self'", "https://assets.claude.ai"],
                "img-src": ["'self'", "https://assets.claude.ai"],
                "connect-src": ["'self'"],
                "font-src": ["'self'", "https://assets.claude.ai"],
                "media-src": ["'self'", "https://assets.claude.ai"],
                "worker-src": ["'self'", "blob:", "https://assets.claude.ai"],
                "frame-src": ["'self'"],
                "base-uri": ["'self'"],
                "form-action": ["'self'"],
              },
            },
            // Microphone and clipboard write both read `declared-denied`,
            // although the host lists both in `sandbox.permissions`.
            permissions: { mode: "custom", allow: {} },
            sandboxAttrs: ["allow-forms"],
            sameOriginAppIframe: true,
            allowFeatures: { fullscreen: "*" },
            browserStorage: {
              localStorage: true,
              sessionStorage: true,
              indexedDB: true,
            },
          },
          mcpAppsOverrides: {
            safeAreaInsets: true,
            availableDisplayModes: ["inline", "fullscreen"],
            hostContextChanged: true,
            toolInfo: true,
            openLinks: true,
            serverTools: true,
            serverResources: true,
            logging: true,
            updateModelContext: true,
            message: true,
            sandboxPermissions: true,
            // From Claude's embedded-sites doc, as on the claude-desktop
            // template. The probe's declared origin was blocked because nobody
            // allowed it.
            cspFrameDomains: true,
            cspBaseUriDomains: false,
            cspConnectDomains: {
              fetch: true,
              xhr: true,
              websocket: true,
            },
            cspResourceDomains: {
              script: true,
              stylesheet: true,
              image: true,
              font: true,
              media: true,
            },
            toolResult: { structuredContent: true },
            downloadFile: false,
          },
        },
      };
      return base;
    },
  },
  {
    id: "claude-code-web",
    label: "Claude Code Web",
    description:
      "Claude Code on the web. claude.ai's widget host, inline only.",
    seed: (opts) => {
      const base = emptyHostConfigInputV2({
        hostStyle: "claude-code-web",
        modelId: "anthropic/claude-haiku-5.5",
        temperature: 1.0,
        requireToolApproval: false,
        // Claude Code's documented default, as on the claude-code template.
        progressiveToolDiscovery: true,
      });
      const theme = opts?.theme ?? DEFAULT_SEED_THEME;
      // Its connectors use claude.ai's stack: the handshake is `claude-ai`
      // 0.1.0 with form and URL elicitation and the MCP UI extension.
      base.clientCapabilities = {
        elicitation: { form: {}, url: {} },
        extensions: {
          [MCP_UI_EXTENSION_ID]: { mimeTypes: [MCP_UI_RESOURCE_MIME_TYPE] },
        },
      };
      // claude.ai's `ui/initialize` advertise without `downloadFile`.
      base.hostCapabilitiesOverride = {
        openLinks: {},
        serverTools: { listChanged: true },
        serverResources: { listChanged: true },
        logging: {},
        updateModelContext: { text: {}, image: {} },
        message: { text: {} },
      };
      base.hostContext = {
        theme,
        displayMode: "inline",
        // Inline only.
        availableDisplayModes: ["inline"],
        containerDimensions: { width: 720, maxHeight: 5000 },
        locale: "en-US",
        timeZone: "America/Los_Angeles",
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36",
        platform: "web",
        deviceCapabilities: { touch: false, hover: true },
        // Sent, all four 0; claude.ai sends 12.
        safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
        styles: {
          variables: CLAUDE_HOST_STYLE_VARIABLES,
          css: { fonts: CLAUDE_FONTS_CSS },
        },
      };
      base.mcpProfile = {
        profileVersion: 1,
        // Same connector stack as claude.ai, so the same documented rule:
        // only a 401 with `WWW-Authenticate: Bearer` starts sign-in.
        unauthorizedChallengeTrigger: "bearer-header",
        mcpProtocolVersion: "auto",
        initialize: {
          supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
          clientInfo: { name: "claude-ai", version: "0.1.0" },
        },
        apps: {
          uiInitialize: {
            hostInfo: { name: "Claude", version: "1.0.0" },
          },
          sandbox: {
            csp: {
              mode: "declared",
              // claude.ai's baseline: every CSP verdict matches it.
              cspDirectives: {
                "script-src": [
                  "'self'",
                  "'unsafe-eval'",
                  "https://assets.claude.ai",
                ],
                "style-src": ["'self'", "https://assets.claude.ai"],
                "img-src": ["'self'", "https://assets.claude.ai"],
                "connect-src": ["'self'"],
                "font-src": ["'self'", "https://assets.claude.ai"],
                "media-src": ["'self'", "https://assets.claude.ai"],
                "worker-src": ["'self'", "blob:", "https://assets.claude.ai"],
                "frame-src": ["'self'"],
                "base-uri": ["'self'"],
                "form-action": ["'self'"],
              },
            },
            // Clipboard write is granted when declared and refused in the
            // control run. Microphone is `declared-denied`.
            permissions: { mode: "custom", allow: { clipboardWrite: true } },
            sandboxAttrs: ["allow-forms"],
            sameOriginAppIframe: true,
            allowFeatures: { fullscreen: "*" },
            browserStorage: {
              localStorage: true,
              sessionStorage: true,
              indexedDB: true,
            },
          },
          mcpAppsOverrides: {
            safeAreaInsets: true,
            availableDisplayModes: ["inline"],
            toolInputPartial: true,
            hostContextChanged: true,
            toolInfo: true,
            openLinks: true,
            serverTools: true,
            serverResources: true,
            logging: true,
            updateModelContext: true,
            message: true,
            sandboxPermissions: true,
            // From Claude's embedded-sites doc, as on the claude template. The
            // probe's declared origin was blocked because nobody allowed it.
            cspFrameDomains: true,
            cspBaseUriDomains: false,
            cspConnectDomains: {
              fetch: true,
              xhr: true,
              websocket: true,
            },
            cspResourceDomains: {
              script: true,
              stylesheet: true,
              image: true,
              font: true,
              media: true,
            },
            toolResult: { structuredContent: true },
            downloadFile: false,
          },
        },
      };
      return base;
    },
  },
  ...claudeMobileTemplates({
    variables: CLAUDE_HOST_STYLE_VARIABLES,
    css: { fonts: CLAUDE_FONTS_CSS },
  }),
  {
    id: "chatgpt",
    label: "ChatGPT",
    description: "OpenAI-style host with ChatGPT protocol.",
    seed: (opts) => {
      const base = emptyHostConfigInputV2({
        hostStyle: "chatgpt",
        // Canonical id (openai/<slug>) so the chat-composer model picker
        // resolves it. Bare "gpt-5" never matched a SUPPORTED_MODELS
        // entry → silently fell back. Luna is the current default ChatGPT
        // model and is hosted (every hosted model is guest-allowed), so
        // guests still get it without an OpenAI key.
        modelId: "openai/gpt-6-luna",
        temperature: 0.7,
        requireToolApproval: false,
        progressiveToolDiscovery: true,
      });
      const theme = opts?.theme ?? DEFAULT_SEED_THEME;
      // Real ChatGPT advertises an `experimental.openai/visibility` flag on top
      // of the SDK-default MCP UI extension. Keep the default extension block
      // (mime types) intact; only add the openai-specific experimental key.
      base.clientCapabilities = {
        ...base.clientCapabilities,
        experimental: {
          "openai/visibility": { enabled: true },
        },
      };
      // Override the preset advertise to match what real ChatGPT publishes in
      // ui/initialize. `sandbox` is intentionally omitted — host-config-v2's
      // canonicalizer strips it from the override anyway (sandbox is per-
      // resource at runtime per SEP-1865; see mcpProfile.apps.sandbox below).
      base.hostCapabilitiesOverride = {
        openLinks: {},
        serverTools: {},
        serverResources: {},
        logging: {},
        message: {},
        updateModelContext: {},
      };
      // Per-resource environment context ChatGPT exposes to MCP apps. Skips
      // `toolInfo` (per-invocation, fills at runtime). `containerDimensions`
      // is included as host policy per SEP-1865 — Views interpret it as
      // "fill your container" intent, not a literal viewport claim. Real
      // ChatGPT publishes `maxWidth: 767.984375` (runtime-measured
      // viewport-minus-padding); rounded to the md breakpoint (768) so the
      // template communicates intent rather than freezing a snapshot.
      base.hostContext = {
        theme,
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen"],
        containerDimensions: { height: 400, maxWidth: 768 },
        locale: "en-US",
        timeZone: "America/Los_Angeles",
        userAgent: "chatgpt",
        platform: "web",
        deviceCapabilities: {
          touch: false,
          hover: true,
        },
        safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      };
      // Host-level MCP profile: identify as openai-mcp during MCP
      // initialize, and lock the iframe CSP down to the same connect/resource
      // domain set real ChatGPT publishes. `mode: "declared"` keeps each
      // resource's own CSP authoritative; `restrictTo` intersects on top so
      // an MCP app can never reach a domain ChatGPT itself wouldn't allow.
      base.mcpProfile = {
        profileVersion: 1,
        // MCPJam policy, never sent to a server: personal ChatGPT receives no
        // MCP Events (OpenAI: Events work only in Work chats). Saved as `{}`,
        // not left out, so caniuse.dev shows "none" rather than "Not yet
        // tested".
        extensions: {
          [MCPJAM_EVENTS_EXTENSION_ID]: {},
        },
        mcpProtocolVersion: "auto",
        // The 2026-08-24 prober capture (2026-07-28 lane) walked `nextCursor`
        // and fetched page two of tools/list.
        paginationTraversal: "full",
        // Same capture: ChatGPT never opened a `subscriptions/listen` stream,
        // so no server notification can reach it. `refetches` stays absent —
        // unprovable while nothing is ever delivered.
        toolListChanged: { listens: true },
        // Mid-session sign-in: from OpenAI's PUBLISHED Apps SDK auth docs,
        // not a probe (no manual measurement pass has happened yet). ChatGPT
        // shows its sign-in UI for a `_meta["mcp/www_authenticate"]` tool
        // result. Its gate (an `oauth2` securitySchemes entry plus both
        // `error` and `error_description`) is the absent trigger, so only the
        // action is written. The 401 pair stays absent (the spec reading).
        toolResultAuthChallenge: "prompt",
        initialize: {
          supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
          // Stored in the established connection-profile envelope. The
          // runtime sends initialize only when a 2025 protocol is selected.
          clientInfo: { name: "openai-mcp", version: "1.0.0" },
        },
        apps: {
          // Match the backend Web preset and current product availability:
          // composer mentions and file capabilities require the desktop app.
          // Explicit client overrides can emulate the broader protocol support.
          pluginExtensions: {
            capabilities: {
              fileResources: false,
              fileViewers: false,
              localFiles: false,
              mentions: false,
            },
            enabled: true,
          },
          modelContextPolicy: { ...CHATGPT_MODEL_CONTEXT_POLICY },
          // MCP Apps extension: hostInfo sent to the View iframe in
          // `ui/initialize`. Different protocol layer from clientInfo
          // above — apps that branch on `hostInfo.name === "chatgpt"`
          // (e.g. OpenAI Apps SDK widgets) need this to take that path.
          uiInitialize: {
            hostInfo: { name: "chatgpt", version: "unknown" },
          },
          mcpAppsOverrides: {
            // 2026-09-29 capture (ChatGPT web): insets sent (all 0), and
            // only inline + fullscreen offered — no pip.
            safeAreaInsets: true,
            availableDisplayModes: ["inline", "fullscreen"],
            cspFrameDomains: true,
            cspBaseUriDomains: true,
            // One directive, one answer: the declared wss endpoint connected
            // while an undeclared one took a real connect-src violation
            // (2026-08-19 probe). The fetch/xhr canaries are blocked too, and
            // the template carries no connect or resource baseline.
            cspConnectDomains: {
              fetch: true,
              xhr: true,
              websocket: true,
            },
            // The 2026-08-23 paired probe (captured 2026-08-24Z) loaded every
            // resource subtype from fastly.jsdelivr.net, an origin the widget
            // declared, in the treatment fixture.
            cspResourceDomains: {
              script: true,
              stylesheet: true,
              image: true,
              font: true,
              media: true,
            },
            // The 2026-08-24 capture called a tool FROM the widget and
            // compared fingerprints on the way back: every ContentBlock kind
            // arrived unchanged and `structuredContent` was forwarded. Widget
            // axis — distinct from `modelVisibleMcpToolResults` (model) and
            // `mcpToolResultImageRendering` (mcpjam's own chat UI).
            toolResult: {
              structuredContent: true,
              content: {
                text: true,
                image: true,
                audio: true,
                resource: true,
                resourceLink: true,
              },
            },
          },
          // Vendor compat-runtime shims. Real ChatGPT exposes the
          // OpenAI Apps SDK `window.openai` surface to widget HTML, so
          // emulating it here keeps existing Apps SDK widgets rendering
          // as their authors intended. Stamped on the template so the
          // JSON editor surfaces the field on day one — without this,
          // the field would only appear after a manual edit and the
          // injected-globals chip would read "(from preset)".
          compatRuntime: {
            openaiApps: true,
            // An omitted method is ON; only turn-OFFs belong here.
            // 2026-09-02: `window.openai.notifyIntrinsicHeight` is gone from
            // ChatGPT's shim. `notifyIntrinsicWidth` is present in its place,
            // so this is a rename on ChatGPT's side rather than a dropped
            // feature — but there is no catalog key for the width form, and a
            // widget calling the height one now hits `undefined`.
            openaiAppsOverrides: {
              notifyIntrinsicHeight: false,
            },
          },
          sandbox: {
            csp: {
              mode: "declared",
              // ChatGPT's own baseline allowlist, merged with the widget's
              // declared domains. There is no connect or resource baseline:
              // `cdn.jsdelivr.net`, `unpkg.com` and `esm.sh` hit a real CSP
              // violation on every connect and resource load when undeclared.
              // Undeclared frame origins are blocked too.
              cspDirectives: {
                "frame-src": ["'self'", "data:", "blob:"],
              },
            },
            permissions: {
              mode: "custom",
              // The widget's frame delegates clipboard-write as well as
              // microphone, ChatGPT advertises both, and both read `granted`
              // only when declared.
              allow: { microphone: true, clipboardWrite: true },
            },
            // The 2026-08-24 capture read and wrote all three browser
            // storage APIs from inside the widget sandbox — every one
            // available, no error. A browser fact, not an MCP one: the MCP
            // Apps spec never mentions storage.
            browserStorage: {
              localStorage: true,
              sessionStorage: true,
              indexedDB: true,
            },
            // sandboxAttrs — captured 2026-05-18 from the outer and
            // inner iframe `sandbox=` attributes. There's an asymmetry:
            //   outer: allow-scripts allow-same-origin allow-forms
            //   inner: allow-scripts allow-same-origin allow-popups
            //          allow-popups-to-escape-sandbox allow-forms
            // Schema applies one set to both layers; use the broader
            // inner set since that's what determines widget runtime
            // behavior. Outer will over-grant allow-popups in MCPJam vs
            // real ChatGPT; the modal-popup widget surface is rare
            // enough that this divergence is acceptable.
            sandboxAttrs: [
              "allow-forms",
              "allow-popups",
              "allow-popups-to-escape-sandbox",
            ],
            // The same capture's inner iframe keeps `allow-same-origin`.
            sameOriginAppIframe: true,
            // allowFeatures — non-spec Permissions Policy extras on the
            // outer iframe. Real ChatGPT emits
            // `clipboard-write *; local-network-access *; microphone *;
            // midi *`:
            //   - clipboard-write + microphone → spec features, modeled
            //     in `permissions.allow` above; both are delegated to the
            //     widget frame.
            //   - local-network-access + midi → ALREADY in MCPJam's
            //     renderer baseline (sandboxed-iframe.tsx's
            //     `outerAllowAttribute` memo), auto-granted to every
            //     host.
            // So ChatGPT contributes no host-specific allowFeatures
            // extras — the runtime grant matches real ChatGPT for free.
          },
        },
      };
      return base;
    },
  },
  {
    id: "chatgpt-desktop",
    label: "ChatGPT Desktop",
    description: "The ChatGPT desktop app's widget host.",
    seed: (opts) => {
      const base = emptyHostConfigInputV2({
        hostStyle: "chatgpt-desktop",
        modelId: "openai/gpt-6-luna",
        temperature: 0.7,
        requireToolApproval: false,
        progressiveToolDiscovery: true,
      });
      const theme = opts?.theme ?? DEFAULT_SEED_THEME;
      // Same client as ChatGPT on the web.
      base.clientCapabilities = {
        ...base.clientCapabilities,
        experimental: {
          "openai/visibility": { enabled: true },
        },
      };
      base.hostCapabilitiesOverride = {
        openLinks: {},
        serverTools: {},
        serverResources: {},
        logging: {},
        message: {},
        updateModelContext: {},
      };
      base.hostContext = {
        theme,
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen"],
        containerDimensions: { height: 400, maxWidth: 768 },
        locale: "en-US",
        timeZone: "America/Los_Angeles",
        userAgent: "chatgpt",
        platform: "desktop",
        deviceCapabilities: { touch: false, hover: true },
        safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      };
      base.mcpProfile = {
        profileVersion: 1,
        // MCPJam policy: no MCP Events, as on the `chatgpt` template.
        extensions: {
          [MCPJAM_EVENTS_EXTENSION_ID]: {},
        },
        mcpProtocolVersion: "auto",
        // From OpenAI's published Apps SDK auth docs, as on the chatgpt
        // template.
        toolResultAuthChallenge: "prompt",
        initialize: {
          supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
          clientInfo: { name: "openai-mcp", version: "1.0.0" },
        },
        apps: {
          // Mentions and the file extensions are available in the desktop
          // app, so every extension is on, as on the codex template.
          pluginExtensions: { enabled: true },
          // The desktop build the Codex app also runs on.
          uiInitialize: {
            hostInfo: { name: "chatgpt", version: "26.1103.60933" },
          },
          mcpAppsOverrides: {
            safeAreaInsets: true,
            availableDisplayModes: ["inline", "fullscreen"],
            hostContextChanged: true,
            openLinks: true,
            serverTools: true,
            serverResources: true,
            logging: true,
            updateModelContext: true,
            message: true,
            // `hostCapabilities.sandbox` carries `csp` only.
            sandboxPermissions: false,
            cspFrameDomains: true,
            cspBaseUriDomains: true,
            cspConnectDomains: {
              fetch: true,
              xhr: true,
              websocket: true,
            },
            cspResourceDomains: {
              script: true,
              stylesheet: true,
              image: true,
              font: true,
              media: true,
            },
            toolResult: { structuredContent: true },
            downloadFile: false,
          },
          compatRuntime: {
            openaiApps: true,
            // Same subset as the Codex app: these methods are undefined on
            // `window.openai`.
            openaiAppsOverrides: {
              uploadFile: false,
              selectFiles: false,
              getFileDownloadUrl: false,
              requestCheckout: false,
              setOpenInAppUrl: false,
              notifyIntrinsicHeight: false,
            },
          },
          sandbox: {
            csp: {
              mode: "declared",
              // Same baseline as the chatgpt template.
              cspDirectives: {
                "frame-src": ["'self'", "data:", "blob:"],
              },
            },
            // Microphone and clipboard write both read `declared-denied`.
            permissions: { mode: "custom", allow: {} },
            browserStorage: {
              localStorage: true,
              sessionStorage: true,
              indexedDB: true,
            },
            sandboxAttrs: [
              "allow-forms",
              "allow-popups",
              "allow-popups-to-escape-sandbox",
            ],
            sameOriginAppIframe: true,
          },
        },
      };
      return base;
    },
  },
  ...chatgptMobileTemplates(),
  {
    id: "chatgpt-work",
    label: "ChatGPT Work",
    description:
      "ChatGPT's work mode on the web: the Codex connector, ChatGPT's widget host.",
    seed: (opts) => {
      const base = emptyHostConfigInputV2({
        hostStyle: "chatgpt-work",
        modelId: "openai/gpt-6-luna",
        temperature: 0.7,
        requireToolApproval: false,
        progressiveToolDiscovery: true,
      });
      const theme = opts?.theme ?? DEFAULT_SEED_THEME;
      // The Codex connector's handshake: form elicitation, the OpenAI form
      // extension and the Skybridge MIME type.
      base.clientCapabilities = {
        extensions: {
          [MCP_UI_EXTENSION_ID]: {
            mimeTypes: [MCP_UI_RESOURCE_MIME_TYPE, "text/html+skybridge"],
          },
          "openai/elicitation": { form: {} },
        },
        experimental: {
          "openai/visibility": { enabled: true },
        },
        elicitation: { form: {} },
      };
      base.hostCapabilitiesOverride = {
        openLinks: {},
        serverTools: {},
        serverResources: {},
        logging: {},
        message: {},
        updateModelContext: {},
      };
      base.hostContext = {
        theme,
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen"],
        containerDimensions: { height: 400, maxWidth: 768 },
        locale: "en-US",
        timeZone: "America/Los_Angeles",
        userAgent: "chatgpt",
        platform: "web",
        deviceCapabilities: { touch: false, hover: true },
        safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      };
      base.mcpProfile = {
        profileVersion: 1,
        // MCPJam policy, never sent to a server: ChatGPT Work receives MCP
        // Events by webhook only (CHATGPT_PROFILE in the SDK).
        extensions: {
          [MCPJAM_EVENTS_EXTENSION_ID]: { webhook: true },
        },
        mcpProtocolVersion: "auto",
        // From OpenAI's published Apps SDK auth docs, as on the chatgpt
        // template.
        toolResultAuthChallenge: "prompt",
        initialize: {
          supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
          clientInfo: { name: "openai-mcp (Codex)", version: "1.0.0" },
        },
        apps: {
          // The chatgpt web preset.
          pluginExtensions: {
            capabilities: {
              fileResources: false,
              fileViewers: false,
              localFiles: false,
              mentions: false,
            },
            enabled: true,
          },
          modelContextPolicy: { ...CHATGPT_MODEL_CONTEXT_POLICY },
          uiInitialize: {
            hostInfo: { name: "chatgpt", version: "unknown" },
          },
          mcpAppsOverrides: {
            safeAreaInsets: true,
            availableDisplayModes: ["inline", "fullscreen"],
            hostContextChanged: true,
            openLinks: true,
            serverTools: true,
            serverResources: true,
            logging: true,
            updateModelContext: true,
            message: true,
            sandboxPermissions: true,
            cspFrameDomains: true,
            cspBaseUriDomains: true,
            cspConnectDomains: {
              fetch: true,
              xhr: true,
              websocket: true,
            },
            cspResourceDomains: {
              script: true,
              stylesheet: true,
              image: true,
              font: true,
              media: true,
            },
            toolResult: { structuredContent: true },
            downloadFile: true,
          },
          compatRuntime: {
            openaiApps: true,
            // Same shim as the chatgpt template: only the height form is
            // missing.
            openaiAppsOverrides: {
              notifyIntrinsicHeight: false,
            },
          },
          sandbox: {
            csp: {
              mode: "declared",
              // Same baseline as the chatgpt template.
              cspDirectives: {
                "frame-src": ["'self'", "data:", "blob:"],
              },
            },
            // Both granted when declared while every never-declared foil was
            // denied.
            permissions: {
              mode: "custom",
              allow: { microphone: true, clipboardWrite: true },
            },
            browserStorage: {
              localStorage: true,
              sessionStorage: true,
              indexedDB: true,
            },
            sandboxAttrs: [
              "allow-forms",
              "allow-popups",
              "allow-popups-to-escape-sandbox",
            ],
            sameOriginAppIframe: true,
          },
        },
      };
      return base;
    },
  },
  {
    id: "chatgpt-work-desktop",
    label: "ChatGPT Work Desktop",
    description:
      "ChatGPT's work mode in the desktop app: the Codex connector, the desktop widget host.",
    seed: (opts) => {
      const base = emptyHostConfigInputV2({
        hostStyle: "chatgpt-work-desktop",
        modelId: "openai/gpt-6-luna",
        temperature: 0.7,
        requireToolApproval: false,
        progressiveToolDiscovery: true,
      });
      const theme = opts?.theme ?? DEFAULT_SEED_THEME;
      // The Codex connector's handshake, as on the chatgpt-work template.
      base.clientCapabilities = {
        extensions: {
          [MCP_UI_EXTENSION_ID]: {
            mimeTypes: [MCP_UI_RESOURCE_MIME_TYPE, "text/html+skybridge"],
          },
          "openai/elicitation": { form: {} },
        },
        experimental: {
          "openai/visibility": { enabled: true },
        },
        elicitation: { form: {} },
      };
      base.hostCapabilitiesOverride = {
        openLinks: {},
        serverTools: {},
        serverResources: {},
        logging: {},
        message: {},
        updateModelContext: {},
      };
      base.hostContext = {
        theme,
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen"],
        containerDimensions: { height: 400, maxWidth: 768 },
        locale: "en-US",
        timeZone: "America/Los_Angeles",
        userAgent: "chatgpt",
        platform: "desktop",
        deviceCapabilities: { touch: false, hover: true },
        safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      };
      base.mcpProfile = {
        profileVersion: 1,
        // MCPJam policy: webhook-only MCP Events, as on the `chatgpt-work`
        // template.
        extensions: {
          [MCPJAM_EVENTS_EXTENSION_ID]: { webhook: true },
        },
        mcpProtocolVersion: "auto",
        // From OpenAI's published Apps SDK auth docs, as on the chatgpt
        // template.
        toolResultAuthChallenge: "prompt",
        initialize: {
          supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
          clientInfo: { name: "openai-mcp (Codex)", version: "1.0.0" },
        },
        apps: {
          // Mentions and the file extensions are available in the desktop
          // app, so every extension is on, as on the codex template.
          pluginExtensions: { enabled: true },
          // A newer desktop build than the chatgpt-desktop template's.
          uiInitialize: {
            hostInfo: { name: "chatgpt", version: "26.1106.51428" },
          },
          mcpAppsOverrides: {
            safeAreaInsets: true,
            availableDisplayModes: ["inline", "fullscreen"],
            hostContextChanged: true,
            openLinks: true,
            serverTools: true,
            serverResources: true,
            logging: true,
            updateModelContext: true,
            message: true,
            // `hostCapabilities.sandbox` carries `csp` only, although
            // clipboard write is honored.
            sandboxPermissions: false,
            cspFrameDomains: true,
            cspBaseUriDomains: true,
            cspConnectDomains: {
              fetch: true,
              xhr: true,
              websocket: true,
            },
            cspResourceDomains: {
              script: true,
              stylesheet: true,
              image: true,
              font: true,
              media: true,
            },
            toolResult: { structuredContent: true },
            downloadFile: false,
          },
          compatRuntime: {
            openaiApps: true,
            // Same subset as the chatgpt-desktop template.
            openaiAppsOverrides: {
              uploadFile: false,
              selectFiles: false,
              getFileDownloadUrl: false,
              requestCheckout: false,
              setOpenInAppUrl: false,
              notifyIntrinsicHeight: false,
            },
          },
          sandbox: {
            csp: {
              mode: "declared",
              // Same baseline as the chatgpt template.
              cspDirectives: {
                "frame-src": ["'self'", "data:", "blob:"],
              },
            },
            // Clipboard write is granted when declared and refused in the
            // control run. Microphone is `declared-denied`.
            permissions: { mode: "custom", allow: { clipboardWrite: true } },
            browserStorage: {
              localStorage: true,
              sessionStorage: true,
              indexedDB: true,
            },
            sandboxAttrs: [
              "allow-forms",
              "allow-popups",
              "allow-popups-to-escape-sandbox",
            ],
            sameOriginAppIframe: true,
          },
        },
      };
      return base;
    },
  },
  {
    id: "mistral",
    label: "Mistral",
    description: "Mistral web host. MCP Apps, no OpenAI shim.",
    seed: (opts) => {
      const base = emptyHostConfigInputV2({
        hostStyle: "mistral",
        // Default the Mistral host to Mistral Large 3 2512 (MCPJam-hosted).
        modelId: "mistralai/mistral-small-2603",
        temperature: 0.7,
        requireToolApproval: false,
      });
      const theme = opts?.theme ?? DEFAULT_SEED_THEME;

      // Le Chat's captured base MCP `initialize` reported:
      //   clientInfo: { name: "mcp", version: "0.1.0" }
      //   clientCapabilities: {}
      // But the same capture rendered MCP Apps and completed ui/initialize.
      // For the normalized MCPJam template, advertise the standard MCP Apps
      // extension explicitly so the canvas/runtime reflect the capability
      // Le Chat demonstrated instead of preserving a contradictory raw quirk.
      base.clientCapabilities = {
        extensions: {
          [MCP_UI_EXTENSION_ID]: {
            mimeTypes: [MCP_UI_RESOURCE_MIME_TYPE],
          },
        },
      };
      base.hostCapabilitiesOverride = {
        openLinks: {},
        serverTools: {},
        serverResources: {},
        logging: {},
        updateModelContext: { text: {} },
        message: { text: {}, image: {} },
      };
      base.hostContext = {
        theme,
        displayMode: "fullscreen",
        availableDisplayModes: ["inline", "fullscreen"],
        containerDimensions: { width: 1130.5 },
        locale: "en",
        timeZone: "America/Los_Angeles",
        userAgent: "Le Chat/1.0.0",
        platform: "web",
        deviceCapabilities: { touch: false, hover: true },
        safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
        styles: {
          variables: getMistralStyleVariables(theme),
        },
      };
      base.mcpProfile = {
        profileVersion: 1,
        // Probed 2026-08-25: Le Chat followed `nextCursor` and fetched page
        // two of tools/list.
        paginationTraversal: "full",
        // No `toolListChanged`: probe-list-changed was never run against this
        // client (verdict `not-sent`), so `refetches` was never asked.
        initialize: {
          supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
          clientInfo: { name: "mcp", version: "0.1.0" },
        },
        apps: {
          uiInitialize: {
            hostInfo: { name: "Le Chat", version: "1.0.0" },
          },
          mcpAppsOverrides: {
            // The 2026-09-02 capture omits `hostContext.safeAreaInsets` entirely.
            safeAreaInsets: false,
            availableDisplayModes: ["inline", "fullscreen"],
            toolInputPartial: true,
            toolCancelled: false,
            hostContextChanged: true,
            resourceTeardown: false,
            toolInfo: false,
            openLinks: true,
            serverTools: true,
            serverResources: true,
            logging: true,
            updateModelContext: true,
            message: true,
            sandboxPermissions: true,
            // Flipped by the 2026-08-25 paired capture. Le Chat ships no
            // baseline allowlist of its own, so every canary that loaded did
            // so because the widget declared the origin.
            cspFrameDomains: true,
            cspBaseUriDomains: true,
            cspConnectDomains: {
              fetch: true,
              xhr: true,
              websocket: true,
            },
            cspResourceDomains: {
              script: true,
              stylesheet: true,
              image: true,
              font: true,
              media: true,
            },
            // A widget-initiated tools/call came back with all five
            // ContentBlock kinds unchanged and `structuredContent` intact.
            toolResult: {
              structuredContent: true,
              content: {
                text: true,
                image: true,
                audio: true,
                resource: true,
                resourceLink: true,
              },
            },
            resourcePrefersBorder: false,
            downloadFile: false,
            requestTeardown: false,
            widgetDisplayModeRequests: "accept",
          },
          compatRuntime: { openaiApps: false },
          sandbox: {
            csp: {
              mode: "declared",
            },
            permissions: {
              mode: "custom",
              allow: { clipboardWrite: true },
            },
            sandboxAttrs: ["allow-forms"],
            // All three browser storage APIs were readable and writable from
            // inside the widget sandbox.
            browserStorage: {
              localStorage: true,
              sessionStorage: true,
              indexedDB: true,
            },
          },
        },
      };
      return base;
    },
  },
  {
    id: "goose",
    label: "Goose",
    description:
      "Goose Desktop. MCP Apps rendering, no OpenAI compatibility shim.",
    seed: (opts) => {
      const base = emptyHostConfigInputV2({
        hostStyle: "goose",
        // Goose Desktop is model-provider agnostic. Use MCPJam's smallest
        // hosted model so the simulated chat runs before a user wires their
        // own Goose-like model stack.
        modelId: "openai/gpt-6-luna",
        temperature: 0.7,
        requireToolApproval: false,
      });
      const theme = opts?.theme ?? DEFAULT_SEED_THEME;

      // Captured from Goose Desktop 1.38.0: the client advertises MCP UI
      // support plus roots, sampling, and elicitation. Preserve the raw
      // empty-object shapes instead of normalizing elicitation to
      // `{ form: {} }` so the MCP initialize layer stays faithful.
      base.clientCapabilities = {
        extensions: {
          [MCP_UI_EXTENSION_ID]: {
            mimeTypes: [MCP_UI_RESOURCE_MIME_TYPE],
          },
        },
        roots: {},
        sampling: {},
        elicitation: {},
      };

      // Progressive tool discovery ON for Goose-shaped hosts. Product
      // choice, not probe data: tool disclosure is an MCPJam execution
      // policy and does not appear in the MCP initialize handshake.
      base.progressiveToolDiscovery = true;

      // Goose's captured `ui/initialize` response only advertised
      // `openLinks`. It rendered the View and supplied rich HostContext,
      // but did not claim serverTools, resources, logging, message, or
      // updateModelContext.
      base.hostCapabilitiesOverride = {
        openLinks: {},
      };

      base.hostContext = {
        theme,
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen", "pip"],
        containerDimensions: { width: 1274 },
        locale: "en-US",
        timeZone: "America/Los_Angeles",
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Goose/1.38.0 Chrome/146.0.7680.65 Electron/41.0.0 Safari/537.36",
        platform: GOOSE_PLATFORM,
        deviceCapabilities: { touch: false, hover: true },
        safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
        styles: {
          variables: GOOSE_HOST_STYLE_VARIABLES,
          css: { fonts: GOOSE_FONT_CSS },
        },
      };

      base.mcpProfile = {
        profileVersion: 1,
        // Goose sends `traceparent` in a tool call's `_meta`.
        extensions: {
          [MCPJAM_TRACE_CONTEXT_EXTENSION_ID]: { toolCalls: true },
        },
        initialize: {
          supportedProtocolVersions: ["2025-03-26"],
          clientInfo: { name: "goose-desktop", version: "1.38.0" },
        },
        apps: {
          uiInitialize: {
            hostInfo: { name: "MCP-UI Host", version: "1.0.0" },
          },
          mcpAppsOverrides: {
            availableDisplayModes: ["inline", "fullscreen", "pip"],
            toolInputPartial: false,
            toolCancelled: false,
            hostContextChanged: false,
            resourceTeardown: false,
            toolInfo: true,
            openLinks: true,
            serverTools: false,
            serverResources: false,
            logging: false,
            updateModelContext: false,
            message: false,
            sandboxPermissions: false,
            cspFrameDomains: false,
            cspBaseUriDomains: false,
            cspConnectDomains: {
              fetch: false,
              xhr: false,
            },
            cspResourceDomains: {
              script: false,
              stylesheet: false,
              image: false,
              font: false,
              media: false,
            },
            resourcePrefersBorder: true,
            downloadFile: false,
            requestTeardown: false,
            widgetDisplayModeRequests: "accept",
          },
          compatRuntime: { openaiApps: false },
          sandbox: {
            csp: {
              mode: "declared",
              cspDirectives: {
                "font-src": ["https://cash-f.squarecdn.com"],
              },
            },
            permissions: {
              mode: "custom",
              allow: {},
            },
            sandboxAttrs: ["allow-forms"],
          },
        },
      };
      return base;
    },
  },
  {
    id: "slack",
    label: "Slackbot",
    description:
      "Slackbot MCP host. MCP Apps rendering, no OpenAI compatibility shim.",
    seed: (opts) => {
      const base = emptyHostConfigInputV2({
        hostStyle: "slack",
        // Slackbot's MCP host is model-provider agnostic toward the server.
        // Use MCPJam's smallest hosted model so simulated chats run before a
        // user wires their own Slackbot-shaped model stack.
        modelId: "openai/gpt-6-luna",
        temperature: 0.7,
        requireToolApproval: false,
      });
      const theme = opts?.theme ?? DEFAULT_SEED_THEME;

      // Captured from Slackbot on 2026-06-24: the base MCP initialize path
      // advertises only the MCP UI extension. Preserve that exact surface.
      base.clientCapabilities = {
        extensions: {
          // Probed 2026-08-26: Slack advertises its own Block Kit extension
          // alongside the spec's MCP Apps one.
          "io.slack/block-kit": {
            mimeTypes: ["application/vnd.slack.blocks+json"],
          },
          [MCP_UI_EXTENSION_ID]: {
            mimeTypes: [MCP_UI_RESOURCE_MIME_TYPE],
          },
        },
      };

      // Captured from Slack's `ui/initialize` response. Re-probed 2026-08-26:
      // `message: { text: {} }` IS present; updateModelContext and
      // downloadFile still are not.
      base.hostCapabilitiesOverride = {
        openLinks: {},
        serverTools: {},
        serverResources: {},
        logging: {},
        message: { text: {} },
      };

      // Per-resource environment context Slackbot exposes to MCP apps.
      // `toolInfo` is omitted here because it is per-invocation and filled by
      // the renderer when the matrix enables it.
      base.hostContext = {
        theme,
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen"],
        containerDimensions: { maxWidth: 598 },
        locale: "en-US",
        timeZone: "America/Los_Angeles",
        platform: "web",
        deviceCapabilities: { touch: false, hover: true },
        styles: {
          variables: getSlackStyleVariables(theme),
          css: { fonts: SLACK_FONT_CSS },
        },
      };

      base.mcpProfile = {
        profileVersion: 1,
        // The latest capture is the first to see a `tools/list` from Slack:
        // it fetched page one and stopped without following `nextCursor`.
        // Earlier runs saw none at all, which is why this was unwritten.
        paginationTraversal: "firstPageOnly",
        initialize: {
          supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
          // "Slackbot" is the product name this catalog uses throughout. The
          // 2026-08-26 capture reports "Slack MCP Client" / "Slack" on the
          // wire; the established name is kept here deliberately.
          clientInfo: { name: "Slackbot MCP Client", version: "1.0.0" },
        },
        apps: {
          uiInitialize: {
            hostInfo: { name: "Slackbot", version: "1.0.0" },
          },
          mcpAppsOverrides: {
            // The 2026-09-03 captures (both themes) omit the key entirely.
            safeAreaInsets: false,
            availableDisplayModes: ["inline", "fullscreen"],
            toolInputPartial: false,
            toolCancelled: false,
            hostContextChanged: false,
            resourceTeardown: false,
            toolInfo: true,
            openLinks: true,
            serverTools: true,
            serverResources: true,
            logging: true,
            // Confirmed 2026-08-26: the widget's updateModelContext call
            // came back -32601 Method not found.
            updateModelContext: false,
            // Flipped: hostCapabilities advertises `message: { text: {} }`.
            message: true,
            sandboxPermissions: false,
            cspFrameDomains: false,
            cspBaseUriDomains: false,
            // Paired capture 2026-08-26: Slack honors the declared list for
            // fetch, XHR and every resource subtype, and blocks the declared
            // WebSocket origin — the only host probed where one connect
            // method diverges from the other two.
            cspConnectDomains: {
              fetch: true,
              xhr: true,
              websocket: false,
            },
            cspResourceDomains: {
              script: true,
              stylesheet: true,
              image: true,
              font: true,
              media: true,
            },
            // Every ContentBlock kind reached the widget with an unchanged
            // fingerprint and `structuredContent` was forwarded.
            toolResult: {
              structuredContent: true,
              content: {
                text: true,
                image: true,
                audio: true,
                resource: true,
                resourceLink: true,
              },
            },
            resourcePrefersBorder: false,
            downloadFile: false,
            requestTeardown: false,
            widgetDisplayModeRequests: "accept",
          },
          compatRuntime: { openaiApps: false },
          sandbox: {
            csp: {
              // Slack proxies the View with the resource-declared CSP payload
              // in the sandbox URL. Do not add a host-side restrictTo
              // allowlist: that would intersect with the View declaration and
              // can only make widgets fail under MCPJam-as-Slack.
              mode: "declared",
            },
            permissions: {
              mode: "custom",
              // The captured iframe had no `allow` attribute, so do not grant
              // resource-declared permissions until Slack is observed doing so.
              allow: {},
            },
            // Captured iframe sandbox:
            // `allow-scripts allow-same-origin allow-forms`. The first two
            // are the renderer baseline; `allow-forms` is Slack's addition.
            sandboxAttrs: ["allow-forms"],
            // All three browser storage APIs were readable and writable from
            // inside the widget sandbox — the iframe's own behavior, since
            // Slack publishes no `sandbox` capability at all.
            browserStorage: {
              localStorage: true,
              sessionStorage: true,
              indexedDB: true,
            },
            // The App has a real origin of its own (`app-….slack-mcps.com`).
            sameOriginAppIframe: true,
          },
        },
      };
      return base;
    },
  },
  {
    id: "cursor",
    label: "Cursor",
    description:
      "Cursor IDE chat panel. MCP UI extension on, no message/updateModelContext.",
    seed: (opts) => {
      const base = emptyHostConfigInputV2({
        hostStyle: "cursor",
        progressiveToolDiscovery: true,
        // Canonical id (anthropic/<slug>) so the chat-composer model
        // picker resolves it. Bare "claude-sonnet-4-5" never matched a
        // SUPPORTED_MODELS entry → silently fell back. Sonnet 4.5 is in
        // MCPJAM_GUEST_ALLOWED_MODEL_IDS (4.6 is gated); guests get it
        // without an Anthropic key. Anthropic-flavored default matches
        // Cursor's typical chat config — users can swap any model after.
        modelId: "anthropic/claude-haiku-5.5",
        temperature: 0.7,
        requireToolApproval: false,
        // Real Cursor (3.4.20 probe) doesn't yet implement SEP-1865
        // visibility filtering — app-only tools still flow to the model.
        // Faithful mirror: MCPJam-as-Cursor leaves visibility off so the
        // inspector behaves the same way. Every other template inherits
        // the spec-default `true` via emptyHostConfigInputV2.
        respectToolVisibility: false,
      });
      const theme = opts?.theme ?? DEFAULT_SEED_THEME;
      // clientCapabilities: matches what real Cursor publishes during MCP
      // `initialize` — declares MCP UI support plus its own elicitation
      // and roots flags. We keep the SDK-default UI extension entry
      // (`mimeTypes: ["text/html;profile=mcp-app"]`) and layer the
      // cursor-specific `elicitation` / `roots` declarations on top.
      base.clientCapabilities = {
        ...base.clientCapabilities,
        elicitation: { form: {} },
        roots: { listChanged: false },
      };
      // hostCapabilities override: captured verbatim from a Cursor 3.4.20
      // probe. Notably no `updateModelContext` and no `message` (Cursor
      // doesn't surface a way for widgets to push text back to the model
      // turn or seed the next user message). `listChanged: false` is
      // explicit — apps that gate on it need to know real Cursor doesn't
      // forward those notifications.
      base.hostCapabilitiesOverride = {
        openLinks: {},
        serverTools: { listChanged: false },
        serverResources: { listChanged: false },
        logging: {},
      };
      // Per-resource environment context Cursor exposes to MCP apps.
      // `containerDimensions` and theming come straight from the probe;
      // `availableDisplayModes` is a single-element list because Cursor
      // currently only renders inline (no fullscreen / pip).
      base.hostContext = {
        theme,
        displayMode: "inline",
        availableDisplayModes: ["inline"],
        containerDimensions: { width: 649, maxHeight: 800 },
        locale: "en-US",
        timeZone: "America/Los_Angeles",
        userAgent: "cursor",
        platform: "desktop",
      };
      base.mcpProfile = {
        profileVersion: 1,
        // Probed on Cursor 3.32.23: followed `nextCursor` to page
        // two of tools/list. 3.14.27 had stopped at page one.
        paginationTraversal: "full",
        // Same capture: opened the GET SSE stream, took list_changed on the
        // call's response stream, and re-issued tools/list 240 ms later.
        // Written out so the caniuse row reads "supported" rather than the em
        // dash an absent knob renders as.
        toolListChanged: { listens: true, refetches: true },
        initialize: {
          supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
          // Base MCP protocol: clientInfo sent to MCP servers during
          // `initialize`. Matches Cursor's outer-IDE identity.
          clientInfo: { name: "cursor-vscode", version: "1.0.0" },
        },
        apps: {
          uiInitialize: {
            // MCP Apps extension: hostInfo sent to the View iframe in
            // `ui/initialize`. Apps that branch on `hostInfo.name === "Cursor"`
            // need this to take that path. The version is identity metadata
            // only; bumped with the latest re-probe.
            hostInfo: { name: "Cursor", version: "3.32.24" },
          },
          mcpAppsOverrides: {
            // The 2026-09-02 capture omits `hostContext.safeAreaInsets` entirely.
            safeAreaInsets: false,
            cspConnectDomains: {
              fetch: true,
              xhr: true,
              websocket: true,
            },
            cspResourceDomains: {
              script: true,
              stylesheet: true,
              image: true,
              font: true,
              media: true,
            },
            // A widget-initiated tools/call came back with all five
            // ContentBlock kinds unchanged and `structuredContent` intact.
            toolResult: {
              structuredContent: true,
              content: {
                text: true,
                image: true,
                audio: true,
                resource: true,
                resourceLink: true,
              },
            },
            // Flipped 2026-08-26: `downloadFile` is absent from Cursor's
            // hostCapabilities.
            downloadFile: false,
          },
          sandbox: {
            csp: {
              // No host-side `restrictTo` — see the Claude template for
              // the full rationale. Cursor's live probe ships the same
              // canonical AI-lab allowlist, but mirroring it would
              // intersect-trap any widget reaching another origin.
              mode: "declared",
            },
            permissions: {
              // Only clipboardWrite per probe; everything else stays off.
              mode: "custom",
              allow: { clipboardWrite: true },
            },
            // All three browser storage APIs were readable and writable from
            // inside the widget sandbox.
            browserStorage: {
              localStorage: true,
              sessionStorage: true,
              indexedDB: true,
            },
            // The App has a real origin of its own (`vscode-webview://…`).
            sameOriginAppIframe: true,
          },
        },
      };
      return base;
    },
  },
  {
    id: "codex",
    label: "Codex",
    description: "OpenAI Codex host with MCP Apps support.",
    seed: () => {
      const base = emptyHostConfigInputV2({
        // Dedicated Codex skin (OpenAI Apps SDK profile + ChatGPT chat
        // surface colors + the shimmering "Thinking" indicator). See
        // CODEX_HOST_STYLE in client-styles/built-ins.ts.
        hostStyle: "codex",
        progressiveToolDiscovery: true,
        // Canonical hosted id so the chat-composer model picker resolves it.
        modelId: "openai/gpt-6-luna",
        temperature: 0.7,
        requireToolApproval: false,
        // Run the REAL OpenAI Codex runtime (the @ai-sdk/harness-codex adapter)
        // instead of MCPJam's emulated engine — mirrors the claude-code template.
        // The harness executes inside an attached personal computer, so seed one
        // too; the backend enforces the `harness ⇒ computer` invariant on write.
        // Gated in the UI behind the `codex-host-enabled` flag.
        harness: "codex",
        computer: { kind: "personal" },
      });
      // Probed 2026-08-19. Codex advertises MCP Apps, and lists the legacy
      // ChatGPT mime type alongside the spec one.
      base.clientCapabilities = {
        extensions: {
          [MCP_UI_EXTENSION_ID]: {
            mimeTypes: [MCP_UI_RESOURCE_MIME_TYPE, "text/html+skybridge"],
          },
          // Since 0.158 (2026-09-29) Codex also advertises OpenAI's form
          // extensions. The plugin extension host answers
          // `openai/elicitation/create`, so mirror the real client; turning
          // the client's plugin extensions (or forms) off removes both.
          "openai/elicitation": { form: {} },
          "openai/form": {},
        },
        // Form only: on 2026-10-12 URL elicitation failed with -32600.
        elicitation: { form: {} },
      };
      base.hostContext = {
        theme: "dark",
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen"],
        locale: "en-US",
        timeZone: "America/Los_Angeles",
        userAgent: "chatgpt",
        platform: "desktop",
        deviceCapabilities: { touch: false, hover: true },
        safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      };
      base.mcpProfile = {
        profileVersion: 1,
        // Probed 2026-10-12 (2026-07-28 lane): followed `nextCursor` and
        // fetched page two. The 2026-08-26 legacy run had stopped at page one.
        paginationTraversal: "full",
        // Same capture: Codex opens the standalone GET SSE stream and
        // list_changed reached it on the call's response stream, but no
        // tools/list followed.
        toolListChanged: { listens: true, refetches: false },
        // 2026-10-12: Codex now connects over `server/discover` at 2026-07-28.
        mcpProtocolVersion: "auto",
        initialize: {
          supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
          // 2026-10-12 capture. Was `codex-mcp-client` 0.158.0-alpha.2.1.
          clientInfo: {
            name: "openai-mcp (Codex)",
            version: "1.0.0",
          },
        },
        apps: {
          // Both name and version are now probed: the latest capture
          // reported `chatgpt` 26.1103.60933 (the backend catalog's `codex`
          // row). That replaces the ASSUMED 26.928.20710, a deliberate bump
          // past the then-latest capture to OpenAI's documented minimum
          // desktop build for the DevDay 2026 extensions (mcp-extensions
          // patterns.md), which Apps such as Bits & Bolts check before
          // enabling themselves. The probed build is past that minimum.
          uiInitialize: {
            hostInfo: { name: "chatgpt", version: "26.1120.50957" },
          },
          // OpenAI plugin extensions are on by default for Codex; each one
          // can be switched off in the client's Apps tab.
          pluginExtensions: { enabled: true },
          sandbox: {
            // Codex honors the widget's declared CSP lists; the directives
            // below are its own baseline, merged on top of that declaration.
            csp: {
              mode: "declared",
              // Same as ChatGPT: no connect or resource baseline, so only the
              // frame and base-uri entries are listed.
              cspDirectives: {
                "frame-src": ["'self'", "data:", "blob:"],
                "base-uri": ["'none'"],
              },
            },
            // Clipboard write is granted when declared (`paired-transition`);
            // it has not been stable across captures, so re-check it on every
            // probe. Microphone was `declared-denied`, and on 26.1120.50957
            // it asked (`prompt`).
            permissions: { mode: "custom", allow: { clipboardWrite: true } },
            // All three browser storage APIs were readable and writable from
            // inside the widget sandbox. Not an MCP concept — the MCP Apps
            // spec says nothing about storage.
            browserStorage: {
              localStorage: true,
              sessionStorage: true,
              indexedDB: true,
            },
            // The prober saw the App iframe carry `allow-same-origin`, with a
            // real origin of its own.
            sameOriginAppIframe: true,
          },
          mcpAppsOverrides: {
            // Correction: absent through 2026-09-02; the 2026-09-29 capture
            // (Codex 0.158) sends `hostContext.safeAreaInsets`, all zeros.
            safeAreaInsets: true,
            availableDisplayModes: ["inline", "fullscreen"],
            toolInputPartial: true,
            hostContextChanged: true,
            openLinks: true,
            serverTools: true,
            serverResources: true,
            logging: true,
            updateModelContext: true,
            message: true,
            toolInfo: false,
            // Both advertised from 26.1120.50957.
            downloadFile: true,
            sandboxPermissions: true,
            cspFrameDomains: true,
            cspBaseUriDomains: true,
            cspConnectDomains: {
              fetch: true,
              xhr: true,
              websocket: true,
            },
            // Paired capture 2026-08-26: the treatment fixture declared
            // fastly.jsdelivr.net, outside the baseline above, and every
            // declared resource subtype loaded.
            cspResourceDomains: {
              script: true,
              stylesheet: true,
              image: true,
              font: true,
              media: true,
            },
            // A widget-initiated tools/call came back with all five
            // ContentBlock kinds unchanged and `structuredContent` intact.
            toolResult: {
              structuredContent: true,
              content: {
                text: true,
                image: true,
                audio: true,
                resource: true,
                resourceLink: true,
              },
            },
            resourcePrefersBorder: true,
            toolCancelled: false,
            resourceTeardown: false,
            requestTeardown: false,
            widgetDisplayModeRequests: "accept",
          },
          compatRuntime: {
            openaiApps: true,
            // `requestClose` and `requestModal` are functions, so neither is
            // turned off.
            openaiAppsOverrides: {
              uploadFile: false,
              selectFiles: false,
              getFileDownloadUrl: false,
              requestCheckout: false,
              setOpenInAppUrl: false,
              notifyIntrinsicHeight: false,
            },
          },
        },
      };
      return base;
    },
  },
  {
    id: "codex-cli",
    label: "Codex CLI",
    description:
      "OpenAI Codex in a terminal. Form and URL elicitation, no widget rendering.",
    seed: () => {
      const base = emptyHostConfigInputV2({
        hostStyle: "codex-cli",
        // Codex's default, as on the codex template.
        progressiveToolDiscovery: true,
        modelId: "openai/gpt-6-luna",
        temperature: 0.7,
        // New clients ask before a tool runs; saved clients keep theirs.
        requireToolApproval: true,
        harness: "codex",
        computer: { kind: "personal" },
        // MCPJam's outer limit, the only explicit timeout native forwarding
        // admits.
        connectionDefaults: { headers: {}, requestTimeout: 300_000 },
      });
      // Codex CLI 0.168.0's measured handshake, at the version MCPJam runs
      // (the Inspector's `CODEX_NATIVE_CLIENT`). No UI extension, so this
      // replaces the SDK default rather than spreading on top of it.
      base.clientCapabilities = {
        elicitation: { form: {}, url: {} },
      };
      base.hostCapabilitiesOverride = {};
      base.mcpProfile = {
        profileVersion: 1,
        // It followed `nextCursor` to page two of tools/list, and opened the
        // standalone GET SSE stream.
        paginationTraversal: "full",
        toolListChanged: { listens: true },
        // Pinned to the one revision it connected on. It sent `initialize`
        // and never tried `server/discover`, which Auto would probe first.
        mcpProtocolVersion: "2025-06-18",
        initialize: {
          supportedProtocolVersions: ["2025-06-18"],
          clientInfo: {
            name: "codex-mcp-client",
            title: "Codex",
            version: "0.163.0",
          },
        },
        apps: {
          // The Codex harness turns plugin extensions on by default, and they
          // would add `openai/elicitation` to the handshake. The CLI does not
          // send it.
          pluginExtensions: { enabled: false },
          mcpAppsOverrides: MCP_APPS_NO_CLAIMS,
        },
      };
      return base;
    },
  },
  githubCopilotTemplate,
  {
    id: "copilot-cli",
    label: "GitHub Copilot CLI",
    description:
      "Run GitHub Copilot CLI with your selected MCP tools in a hosted sandbox.",
    seed: () => ({
      ...emptyHostConfigInputV2({
        hostStyle: "copilot-cli",
        modelId: "openai/gpt-5.5",
        temperature: 1,
        requireToolApproval: true,
        // The CLI lists and calls `_meta.ui.visibility: ["app"]` tools
        // (measured on 1.0.92), so filtering them would hide tools it exposes.
        respectToolVisibility: false,
        harness: "copilot-cli",
        computer: { kind: "personal" },
        // MCPJam's outer limit, the only explicit timeout native forwarding
        // admits.
        connectionDefaults: { headers: {}, requestTimeout: 300_000 },
      }),
      // Native Copilot CLI enables search automatically above ~30 tools.
      progressiveToolDiscovery: undefined,
      // The CLI's measured handshake (the Inspector's
      // `COPILOT_CLI_NATIVE_CLIENT`), so a forwarded turn and a bridged one
      // show a server the same client. It negotiates as MCPJam's default
      // does, so no protocol pin. Kept in lockstep with the backend template.
      clientCapabilities: { sampling: {} },
      hostCapabilitiesOverride: {},
      mcpProfile: {
        profileVersion: 1,
        initialize: { clientInfo: { name: "copilot-cli", version: "1.0.92" } },
        // Probed: it followed `nextCursor` and fetched page two of tools/list.
        paginationTraversal: "full",
        // It opened the `subscriptions/listen` channel.
        toolListChanged: { listens: true },
        apps: { mcpAppsOverrides: MCP_APPS_NO_CLAIMS },
      },
    }),
  },
  {
    id: "cursor-cli",
    label: "Cursor CLI",
    description:
      "Cursor's coding CLI (cursor-agent, over ACP). Runs on your own Cursor account; no widget rendering.",
    seed: () => {
      const base = emptyHostConfigInputV2({
        // Its own skin, NOT the emulated `cursor` style: that one mirrors the
        // Cursor IDE's chat panel, which renders MCP Apps in a webview. This is
        // a terminal CLI. See CURSOR_CLI_HOST_STYLE in
        // client-styles/built-ins.ts.
        hostStyle: "cursor-cli",
        // A NEUTRAL SENTINEL, not a real provider model. The adapter passes no
        // model at all: cursor-agent runs on the customer's Cursor account and
        // Cursor Auto picks. Seeding `anthropic/...` here would put a model id
        // into traces and eval metadata that nothing ever ran — the one thing
        // a host template must not fabricate. Matches the backend catalog seed.
        modelId: "cursor/auto",
        temperature: 1.0,
        // New clients ask before a tool runs; saved clients keep theirs.
        requireToolApproval: true,
        // The real CLI ignores SEP-1865 App-only visibility: it lists
        // `_meta.ui.visibility: ["app"]` tools to its model and calls them.
        // Filtering them here would hide tools the CLI exposes.
        respectToolVisibility: false,
        // MCPJam's emulated loop uses its own search tools to mirror Cursor's
        // MCP search. The native Cursor CLI performs its own discovery.
        progressiveToolDiscovery: true,
        // Run the REAL Cursor CLI (the @ai-sdk/harness-cursor adapter) instead
        // of MCPJam's emulated engine. It executes inside an attached personal
        // computer, so seed one too — the backend enforces `harness ⇒ computer`
        // on write.
        harness: "cursor",
        computer: { kind: "personal" },
        // MCPJam's outer limit, not Cursor's. Cursor cancels its own MCP calls
        // 60 s after sending them, so that limit governs on every route, and
        // native forwarding admits no other explicit timeout than this one.
        connectionDefaults: { headers: {}, requestTimeout: 300_000 },
      });
      // The CLI's measured handshake (the Inspector's
      // `CURSOR_CLI_NATIVE_CLIENT`), so a forwarded turn and a bridged one
      // show a server the same client: form elicitation, which the CLI
      // declines itself. Not the UI extension it also declares, which would
      // have MCPJam render Views the CLI never shows. Replaced, not spread, so
      // the SDK default's UI extension stays out. Kept in lockstep with the
      // backend template.
      base.clientCapabilities = { elicitation: { form: {} } };
      // CLI client: no widget rendering, so `hostContext` stays empty and the
      // host-side app advertise is explicitly zeroed. `{}` is "advertise
      // nothing" (resolveEffectiveHostCapabilities treats it distinctly from
      // `undefined`/preset-inherit), so the Apps tab shows an honest empty
      // hostCapabilities instead of inheriting a style preset's claims.
      base.hostCapabilitiesOverride = {};
      //
      // The CLI's native toolset (bash/read/edit/…) is NOT seeded into
      // `builtInToolIds`: under `harness: "cursor"` those come from the real
      // runtime inside the sandbox, not MCPJam's built-in tool registry.
      //
      // The CLI's own negotiation, measured: `initialize` at 2025-11-25 on
      // every server, and `server/discover` at 2026-07-28 only after a
      // `-32022` refusal naming it. Not a pin: Auto would probe 2026-07-28
      // first and land a both-era server on a revision the CLI never speaks.
      base.mcpProfile = {
        profileVersion: 1,
        versionNegotiation: "legacy-first",
        initialize: { clientInfo: { name: "Cursor", version: "1.0.0" } },
      };
      return base;
    },
  },
  OPENCODE_TEMPLATE,
  {
    id: "copilot",
    // Bare product name, like every other template here. The emulated profile
    // version stays in `mcpProfile` (clientInfo/hostInfo) and must not ride
    // along in the label: callers turn `label` into the created host's NAME
    // (App.tsx, CreateHostDialog), and host names are what logo-by-name
    // resolution and the `?template=copilot` open-vs-create lookup match on.
    label: "Copilot",
    description: "Microsoft 365 Copilot host. OpenAI-shaped Apps SDK.",
    seed: (opts) => {
      const base = emptyHostConfigInputV2({
        hostStyle: "copilot",
        // Match the backend's supported default for Copilot so offline
        // template creation uses the same model as the live catalog.
        modelId: "openai/gpt-6-luna",
        temperature: 0.7,
        requireToolApproval: false,
      });
      const theme = opts?.theme ?? DEFAULT_SEED_THEME;
      // Copilot's MCP client identity is not publicly documented; declare
      // an experimental `microsoft/copilot` flag so any app that branches
      // on it can detect the host. Keep the SDK-default UI extension entry
      // (`mimeTypes: ["text/html;profile=mcp-app"]`) intact.
      base.clientCapabilities = {
        ...base.clientCapabilities,
        experimental: { "microsoft/copilot": { enabled: true } },
      };
      // Capability advertise, from the 2026-10-12 probe's ui/initialize.
      // Microsoft's doc lists only openLink, callServerTool, sendMessage and
      // updateModelContext, but real Copilot also advertises serverResources,
      // logging and downloadFile. `text` sub-fields mirror the style entry.
      base.hostCapabilitiesOverride = {
        openLinks: {},
        serverTools: {},
        serverResources: {},
        logging: {},
        downloadFile: {},
        message: { text: {} },
        updateModelContext: { text: {} },
      };
      // Per-resource environment context. `containerDimensions` communicates
      // a flexible-height policy (widget can grow up to `maxHeight: 400`),
      // matching Copilot's documented `viewport.maxHeight` model — the doc
      // maps `window.openai.maxHeight` → `app.getHostContext()?.viewport?.maxHeight`,
      // i.e. a flexible vertical bound (widget scrolls up to a max), not a
      // fixed render-at-400 directive. NOTE: the MCPJam renderer currently
      // applies `ui/notifications/size-changed.height` directly to the
      // iframe without clamping against `containerDimensions.maxHeight`
      // (mcp-apps-renderer.tsx), so a widget reporting `height: 900` will
      // render at 900px in MCPJam-as-Copilot even though real Copilot
      // would scroll/cap at 400px. Renderer-level enforcement is a
      // follow-up that affects every template with a `maxHeight` (Claude
      // 5000, MCPJam 5000); until it lands, treat this profile as a
      // best-effort "tells widgets the cap" advertise — overflowing
      // widgets will look fine here but not in production Copilot.
      // `availableDisplayModes` is kept as
      // ["inline", "fullscreen"] because omitting it falls back to the
      // inspector default ["inline", "pip", "fullscreen"], which would
      // claim `pip` support Copilot doesn't have — a worse lie than the
      // known minor gap that Microsoft's docs mark
      // `app.getHostContext()?.availableDisplayModes` as ❌ (Copilot
      // widgets can't actually introspect this field on the real host).
      base.hostContext = {
        theme,
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen"],
        containerDimensions: { maxHeight: 400, maxWidth: 768 },
        locale: "en-US",
        timeZone: "America/Los_Angeles",
        // The web client's string. It sends no `deviceCapabilities` or
        // `safeAreaInsets`; the Office desktop app sends
        // `officedesktop_fullpage|...` and has no template.
        userAgent: "officeweb_fullpage|client=M365ChatClient",
        // The web client reports "desktop" too.
        platform: "desktop",
      };
      base.mcpProfile = {
        profileVersion: 1,
        // Probed 2026-08-26: followed `nextCursor` and fetched page two.
        paginationTraversal: "full",
        // Copilot never opens the GET SSE stream, and the web client opens no
        // `subscriptions/listen` stream on `server/discover`, so listens:false.
        // `refetches` is deliberately absent (unknown): the 2026-08-26
        // re-fetch came 30,496 ms late (likely routine listing; reacting hosts
        // take ~250 ms) and the 2026-09-29 run saw none within ~6 s.
        toolListChanged: { listens: false },
        // Parked: probed but not published (no field, no caniuse row).
        // No tools/call carried `_meta.progressToken` (0 of 296).
        // progressToken: "never",
        // 2026-10-12: Copilot now connects over `server/discover` at 2026-07-28.
        mcpProtocolVersion: "auto",
        initialize: {
          // Measured on the wire 2026-08-26: Copilot proposes 2024-11-05, the
          // oldest MCP revision, not the 2025-11-25 previously assumed.
          supportedProtocolVersions: [
            "2024-11-05",
            "2025-03-26",
            "2025-06-18",
            "2025-11-25",
          ],
          // 2026-10-12 `server/discover` capture: `Sydney` 1.0.0. Its `title`
          // (`T_<uuid>`) identifies one tenant's agent, so it is omitted. The
          // older legacy handshake sent `mcs` plus routing fields.
          clientInfo: {
            name: "Sydney",
            version: "1.0.0",
          },
        },
        apps: {
          uiInitialize: {
            // MCP Apps extension: hostInfo sent in `ui/initialize`, as
            // measured by the 2026-10-12 probe.
            hostInfo: { name: "M365Copilot", version: "1.0.0" },
          },
          // Vendor compat-runtime shims. Copilot routes widgets through
          // the OpenAI Apps SDK under the hood, so the `window.openai`
          // surface is expected. Stamped on the template (rather than
          // inherited from the preset) so the JSON editor surfaces the
          // field on day one and the injected-globals chip reads as a
          // template choice, not "(from preset)".
          compatRuntime: {
            openaiApps: true,
            // Explicitly persist every method covered by Microsoft's
            // component-bridge table. Methods absent from the vendor table
            // continue to inherit the Copilot style preset.
            openaiAppsOverrides: {
              callTool: true,
              sendFollowUpMessage: true,
              setWidgetState: true,
              requestDisplayMode: "fullscreen-only",
              notifyIntrinsicHeight: true,
              openExternal: true,
              setOpenInAppUrl: true,
              requestModal: false,
              uploadFile: false,
              getFileDownloadUrl: false,
            },
          },
          sandbox: {
            csp: {
              // No host-side `restrictTo` on connect/resource/baseUri
              // — see the Claude template for the full rationale. Real
              // Copilot publishes its own allowlist (AI APIs + jsDelivr
              // + Microsoft Graph + Office CDN), but mirroring it here
              // would only narrow the view's declared CSP via the
              // SEP-1865 intersection rule and silently break widgets
              // reaching anything else.
              //
              // No `frameDomains` restriction either: on 2026-10-12 a
              // declared frame origin loaded in real Copilot.
              mode: "declared",
            },
            permissions: {
              mode: "custom",
              // 2026-10-12 probe: clipboard write works. Microphone was
              // refused even though Copilot advertises it.
              allow: { clipboardWrite: true },
            },
            // The App is an `about:srcdoc` frame, so `location.origin` reads
            // `"null"`, but under `allow-same-origin` it inherits a real
            // origin (`self.origin` is `….widget-renderer.usercontent.microsoft`)
            // and all three storage APIs work.
            browserStorage: {
              localStorage: true,
              sessionStorage: true,
              indexedDB: true,
            },
            sameOriginAppIframe: true,
          },
        },
      };
      return base;
    },
  },
  {
    id: "vscode",
    label: "VS Code",
    description:
      "Visual Studio Code 1.130 chat panel. Inline MCP Apps with tasks, model-context updates, downloads, and a VS Code webview sandbox.",
    seed: (opts) => {
      const base = emptyHostConfigInputV2({
        hostStyle: "vscode",
        // Tool search defaults on for supported Claude models.
        progressiveToolDiscovery: true,
        // VS Code Copilot Chat offers both OpenAI and Anthropic models;
        // default to the same guest-allowed Anthropic model as Cursor
        // (Sonnet 4.5 is in MCPJAM_GUEST_ALLOWED_MODEL_IDS) so the App
        // Builder works without a BYOK key. Users can swap any model after.
        modelId: "anthropic/claude-haiku-5.5",
        temperature: 0.7,
        requireToolApproval: false,
        // The 1.130 probe did not exercise SEP-1865 visibility filtering, so
        // preserve the existing product default instead of inventing support.
        respectToolVisibility: false,
      });
      const theme = opts?.theme ?? DEFAULT_SEED_THEME;
      // Verbatim base-MCP initialize capabilities from VS Code 1.130.0.
      base.clientCapabilities = {
        roots: { listChanged: true },
        sampling: {},
        elicitation: { form: {}, url: {} },
        tasks: {
          list: {},
          cancel: {},
          requests: {
            sampling: { createMessage: {} },
            elicitation: { create: {} },
          },
        },
        extensions: {
          "io.modelcontextprotocol/ui": {
            mimeTypes: ["text/html;profile=mcp-app"],
          },
          // Probed: the client advertised Skills over MCP on its skills/list
          // and skills/get requests, and both succeeded. It never read the
          // skill's SKILL.md, so the prober rates the round trip partial, and
          // the handshake in the same capture did not carry the extension.
          "io.modelcontextprotocol/skills": {},
        },
      };
      // Exact non-sandbox portion of ui/initialize.hostCapabilities. The
      // profile matrix is the runtime source of truth; this legacy field keeps
      // Node-only consumers and exported configs faithful to the raw capture.
      base.hostCapabilitiesOverride = {
        openLinks: {},
        serverTools: { listChanged: true },
        serverResources: { listChanged: true },
        logging: {},
        updateModelContext: {
          audio: {},
          image: {},
          resourceLink: {},
          resource: {},
          structuredContent: {},
        },
        downloadFile: {},
      };
      // Stable host-context fields from the capture. `toolCall`, webview
      // origin, navigator details, and resize deltas are per session and are
      // intentionally not persisted.
      base.hostContext = {
        theme,
        displayMode: "inline",
        // 1.148.0 advertises fullscreen too.
        availableDisplayModes: ["inline", "fullscreen"],
        containerDimensions: { width: 494, maxHeight: 720 },
        locale: "en-us",
        platform: "desktop",
        deviceCapabilities: { touch: false, hover: true },
        styles: {
          variables: getVscodeStyleVariables(theme),
        },
      };
      base.mcpProfile = {
        profileVersion: 1,
        // VS Code sends `traceparent` in a tool call's `_meta`.
        extensions: {
          [MCPJAM_TRACE_CONTEXT_EXTENSION_ID]: { toolCalls: true },
        },
        // Probed 2026-08-24 (VS Code 1.134.0): followed `nextCursor` and
        // fetched page two of tools/list.
        paginationTraversal: "full",
        // Same capture — the only host probed so far that completes the round
        // trip: it opened the GET SSE stream, took list_changed on the call's
        // response stream, and re-issued tools/list 209 ms later. Written out
        // (rather than left to the default) so the caniuse row reads
        // "supported" instead of the em dash an absent knob renders as.
        toolListChanged: { listens: true, refetches: true },
        initialize: {
          supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
          clientInfo: { name: "Visual Studio Code", version: "1.136.1" },
        },
        apps: {
          uiInitialize: {
            // `ui/initialize` reported 1.148.0. The `clientInfo`
            // above is deliberately NOT bumped with it: the wire `clientInfo`
            // has been `copilot-cli` and `vscode-agent-host`.
            hostInfo: { name: "Visual Studio Code", version: "1.148.0" },
          },
          compatRuntime: { openaiApps: false },
          sandbox: {
            csp: {
              // The captured OpenAI, Anthropic, and jsDelivr entries were
              // granted to the host-probe resource because it declared them;
              // they are not a global VS Code allowlist.
              mode: "declared",
            },
            permissions: {
              mode: "custom",
              allow: { clipboardWrite: true },
            },
            sandboxAttrs: [
              "allow-pointer-lock",
              "allow-downloads",
              "allow-forms",
            ],
            // VS Code's bare `allow="feature;"` directives use the iframe
            // source-origin default. Spell it explicitly for our builder.
            // 1.148.0 no longer lists `local-network-access`.
            allowFeatures: {
              "cross-origin-isolated": "'src'",
              autoplay: "'src'",
              "clipboard-read": "'src'",
            },
            // All three browser storage APIs were readable and writable from
            // inside the widget sandbox.
            browserStorage: {
              localStorage: true,
              sessionStorage: true,
              indexedDB: true,
            },
            // The prober saw the View run in a real `vscode-webview://` origin
            // of its own: `self.origin` matched `location.origin`.
            sameOriginAppIframe: true,
          },
          mcpAppsOverrides: {
            // The 2026-09-02 capture omits `hostContext.safeAreaInsets` entirely.
            safeAreaInsets: false,
            availableDisplayModes: ["inline", "fullscreen"],
            // The handshake probe did not exercise lifecycle, display-request,
            // or resource-metadata behavior. These values deliberately retain
            // the existing emulator defaults rather than claiming host evidence.
            toolInputPartial: true,
            toolCancelled: true,
            hostContextChanged: true,
            resourceTeardown: true,
            toolInfo: false,
            openLinks: true,
            serverTools: true,
            serverResources: true,
            logging: true,
            updateModelContext: true,
            message: false,
            sandboxPermissions: true,
            cspFrameDomains: true,
            cspBaseUriDomains: true,
            // Paired capture 2026-08-24: VS Code emits the widget's declared
            // origins verbatim and adds no third-party baseline of its own.
            cspConnectDomains: {
              fetch: true,
              xhr: true,
              websocket: true,
            },
            cspResourceDomains: {
              script: true,
              stylesheet: true,
              image: true,
              font: true,
              media: true,
            },
            // Every ContentBlock kind reached the widget with an unchanged
            // fingerprint and `structuredContent` was forwarded.
            toolResult: {
              structuredContent: true,
              content: {
                text: true,
                image: true,
                audio: true,
                resource: true,
                resourceLink: true,
              },
            },
            resourcePrefersBorder: true,
            downloadFile: true,
            requestTeardown: true,
            widgetDisplayModeRequests: "accept",
          },
        },
      };
      return base;
    },
  },
  {
    id: "agentcore",
    label: "AgentCore",
    description:
      "AWS Bedrock AgentCore runtime. Text MCP servers only, no widget rendering.",
    seed: () => {
      const base = emptyHostConfigInputV2({
        // Neutral stand-in skin (MCPJam house tokens + bedrock logo). See
        // AGENTCORE_HOST_STYLE in client-styles/built-ins.ts.
        hostStyle: "agentcore",
        // AgentCore runs models on Amazon Bedrock (typically Claude).
        // Bedrock ids are BYOK (bare `us.anthropic.claude-*` strings that
        // need AWS creds), so default to the guest-allowed hosted Claude
        // analog — Haiku 4.5 — so the App Builder works without AWS
        // credentials. Users can swap to a real Bedrock model id after.
        modelId: "anthropic/claude-haiku-5.5",
        temperature: 0.7,
        requireToolApproval: false,
      });
      // AgentCore permits only text-based MCP servers — it does NOT render
      // MCP Apps widgets. Like Codex, replace `clientCapabilities` entirely
      // (rather than spreading) so the SDK-default UI extension doesn't leak
      // back in and misrepresent AgentCore as UI-capable. It still surfaces
      // elicitation for text-only interaction.
      //
      // GUESS (unprobed): kept to `elicitation` only. An agent runtime
      // plausibly also advertises `roots` and/or `sampling`, but AgentCore
      // is server-side (no local CLI to run `mcpjam-learn start-host-probe`
      // against), so we can't confirm — left off rather than invented. Add
      // them once a live AgentCore→MCP `initialize` capture is available.
      base.clientCapabilities = {
        elicitation: {},
      };
      // No rendering surface → no hostContext and no hostCapabilitiesOverride
      // (there's no ui/initialize negotiation). Leaves both as the empty
      // defaults from emptyHostConfigInputV2. Same reasoning as the Codex
      // template.
      base.mcpProfile = {
        profileVersion: 1,
        initialize: {
          // GUESS (unprobed) — every value below is a best-effort placeholder
          // chosen to match AWS's product naming, NOT a live capture. Unlike
          // the Codex / Claude Code templates (which carry real
          // `start-host-probe` data here), AgentCore runs server-side so we
          // couldn't probe it locally. Replace verbatim once a real
          // AgentCore→MCP `initialize` is captured: `protocolVersion`,
          // `clientInfo.name` (the actual MCP SDK identity the agent sends —
          // may not be "bedrock-agentcore"), and `version`.
          supportedProtocolVersions: ["2025-06-18"],
          // `title` / `description` / `websiteUrl` land in the pass-through
          // `Record<string, unknown>` per host-config-v2 (backend
          // soft-validates name/version only).
          clientInfo: {
            name: "bedrock-agentcore",
            title: "AgentCore",
            version: "1.0.0",
            description: "AWS Bedrock AgentCore agent runtime",
            websiteUrl: "https://aws.amazon.com/bedrock/agentcore/",
          },
        },
      };
      return base;
    },
  },
  {
    id: "n8n",
    label: "n8n",
    description: "n8n MCP Client Tool. Tools-only client, no widget rendering.",
    seed: () => {
      const base = emptyHostConfigInputV2({
        hostStyle: "n8n",
        // n8n's MCP Client Tool is model-provider agnostic; this hosted
        // default only keeps MCPJam's simulated chat runnable out-of-the-box.
        modelId: "openai/gpt-6-luna",
        temperature: 0.7,
        requireToolApproval: false,
      });
      // Captured from a real @n8n/n8n-nodes-langchain.mcpClientTool probe:
      // it sends an empty capabilities object and no MCP UI extension. Replace
      // the SDK default entirely so the template remains tools-only.
      base.clientCapabilities = {};
      // n8n does not render MCP Apps views, so there is no ui/initialize host
      // capability negotiation, no hostContext, and no OpenAI compat runtime.
      base.hostCapabilitiesOverride = {};
      base.mcpProfile = {
        profileVersion: 1,
        initialize: {
          supportedProtocolVersions: ["2025-11-25"],
          clientInfo: {
            name: "@n8n/n8n-nodes-langchain.mcpClientTool",
            version: "1.3",
          },
        },
      };
      return base;
    },
  },
  {
    id: "gemini",
    label: "Gemini",
    description:
      "Gemini. Renders MCP Apps views, but advertises no sandbox capability.",
    seed: () => {
      const base = emptyHostConfigInputV2({
        hostStyle: "gemini",
        modelId: "google/gemini-3.8-flash",
        temperature: 0.7,
        requireToolApproval: false,
      });
      // NOT what the capture shows, and deliberately so. On the wire Gemini
      // sends `clientCapabilities: {}` — no `io.modelcontextprotocol/ui`
      // extension — yet it demonstrably renders MCP Apps: the same run
      // returned a real `ui/initialize`, a populated `hostContext`, and a CSP
      // the host enforced against the widget's declaration. It renders
      // without advertising.
      //
      // The emulator keys View rendering off this extension, so mirroring the
      // empty object would seed a template that renders nothing while the
      // real product renders fine. Declared here to reproduce observed
      // behavior.
      base.clientCapabilities = {
        extensions: {
          [MCP_UI_EXTENSION_ID]: {
            mimeTypes: [MCP_UI_RESOURCE_MIME_TYPE],
          },
        },
      };
      base.hostContext = {
        theme: "dark",
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen", "pip"],
        // Only `maxHeight` is declared; no width, no safeAreaInsets. The
        // sandbox measured 3132px against the declared 600px cap, so the cap
        // is advisory — captured as declared, not as observed.
        containerDimensions: { maxHeight: 600 },
      };
      base.mcpProfile = {
        profileVersion: 1,
        initialize: {
          // ONE observed negotiation, not a ladder probe.
          supportedProtocolVersions: ["2025-11-25"],
          clientInfo: { name: "google-adk", version: "2.14.1" },
        },
        apps: {
          // `ui/initialize` answers the widget runtime name; the product name
          // `Gemini` arrives separately on `hostContext.hostInfo`.
          uiInitialize: {
            hostInfo: { name: "UCS Widget", version: "1.0" },
          },
          compatRuntime: { openaiApps: false },
          sandbox: {
            csp: { mode: "declared" },
            // `hostCapabilities` carries no `sandbox` block at all, so the
            // host advertises no permission delegation. The permission pair
            // in that run is half-missing, so the empty allow list follows
            // from the absent capability, not from a paired measurement.
            permissions: { mode: "custom", allow: {} },
            browserStorage: {
              localStorage: true,
              sessionStorage: true,
              indexedDB: true,
            },
            sandboxAttrs: ["allow-forms", "allow-popups"],
            // Served from `about:srcdoc`, so `location.origin` reads `null`
            // while `self.origin` is `https://www.gstatic.com`.
            sameOriginAppIframe: true,
          },
          mcpAppsOverrides: {
            openLinks: true,
            logging: true,
            message: true,
            serverResources: true,
            // Absent from `hostCapabilities` — a positive signal.
            serverTools: false,
            updateModelContext: false,
            downloadFile: false,
            sandboxPermissions: false,
            toolInfo: true,
            // Paired CSP probe: every connect and resource subtype and the
            // frame directive honored the declaration; `base-uri` refused it.
            // The host enforces all of this while advertising no sandbox.
            cspConnectDomains: { fetch: true, xhr: true, websocket: true },
            cspResourceDomains: {
              script: true,
              stylesheet: true,
              image: true,
              font: true,
              media: true,
            },
            cspFrameDomains: true,
            cspBaseUriDomains: false,
            toolResult: { structuredContent: true },
            resourcePrefersBorder: true,
            availableDisplayModes: ["inline", "fullscreen", "pip"],
            safeAreaInsets: false,
          },
        },
        // `paginationTraversal` and `toolListChanged` stay unwritten: the
        // capture never saw a `tools/list` and probe-list-changed was never
        // run, so neither question was asked.
      };
      return base;
    },
  },
  {
    id: "perplexity",
    label: "Perplexity",
    description:
      "Perplexity MCP client. Tools-only client, no widget rendering.",
    seed: () => {
      const base = emptyHostConfigInputV2({
        hostStyle: "perplexity",
        // The probe only identifies Perplexity's MCP client, not a reusable
        // model id; keep MCPJam's simulated chat runnable with a hosted model.
        modelId: "openai/gpt-6-luna",
        temperature: 0.7,
        requireToolApproval: false,
      });
      // Captured from the Perplexity host probe: protocol 2025-06-18,
      // clientInfo mcp@0.1.0, and an empty clientCapabilities object.
      base.clientCapabilities = {};
      // No snapshot/UI support in the probe, so keep this template headless.
      base.hostCapabilitiesOverride = {};
      base.mcpProfile = {
        profileVersion: 1,
        initialize: {
          supportedProtocolVersions: ["2025-06-18"],
          clientInfo: { name: "mcp", version: "0.1.0" },
        },
      };
      return base;
    },
  },
  {
    id: "cline",
    label: "Cline",
    description:
      "Cline coding-agent MCP client. Tools-only client, no widget rendering.",
    seed: () => {
      const base = emptyHostConfigInputV2({
        hostStyle: "cline",
        // The probe only identifies Cline's MCP client, not a reusable model
        // id; keep MCPJam's simulated chat runnable with a hosted model.
        modelId: "anthropic/claude-haiku-5.5",
        temperature: 1.0,
        requireToolApproval: false,
      });
      // Captured from the Cline 3.89.2 host probe: protocol 2025-11-25,
      // clientInfo Cline@3.89.2, and an empty clientCapabilities object.
      base.clientCapabilities = {};
      // The probe reported no snapshot ("no-snapshot-yet") and Cline renders
      // its own native agent UI, not MCP Apps widgets — so there is no
      // ui/initialize host-capability negotiation and no hostContext.
      base.hostCapabilitiesOverride = {};
      base.mcpProfile = {
        profileVersion: 1,
        initialize: {
          supportedProtocolVersions: ["2025-11-25"],
          clientInfo: { name: "Cline", version: "3.89.2" },
        },
      };
      return base;
    },
  },
  {
    id: "notion",
    label: "Notion",
    description:
      "Notion AI agent MCP client. Tools-only client, no widget rendering.",
    seed: () => {
      const base = emptyHostConfigInputV2({
        hostStyle: "notion",
        // Notion AI is model-provider agnostic toward MCP servers; this hosted
        // default only keeps MCPJam's simulated chat runnable out-of-the-box.
        modelId: "anthropic/claude-haiku-5.5",
        temperature: 1.0,
        requireToolApproval: false,
        progressiveToolDiscovery: true,
      });
      // Bare client: advertises an empty capabilities object and negotiates no
      // MCP Apps/UI extension (no `mimeTypes`). Replace the SDK default
      // entirely so nothing is layered on top.
      base.clientCapabilities = {};
      // Notion renders its own native agent UI, not MCP Apps widgets, so there
      // is no ui/initialize host-capability negotiation and no hostContext.
      base.hostCapabilitiesOverride = {};
      base.mcpProfile = {
        profileVersion: 1,
        initialize: {
          supportedProtocolVersions: ["2025-11-25"],
          // NOTE: name/version are placeholders — only Notion's browser thinking
          // animation was captured, not its MCP `initialize` handshake. Swap in
          // the real clientInfo once a wire probe is available.
          clientInfo: { name: "notion", version: "1.0.0" },
        },
      };
      return base;
    },
  },
  {
    id: "muse",
    label: "Muse",
    description: "Muse MCP client. Tools-only client, no widget rendering.",
    seed: () => {
      const base = emptyHostConfigInputV2({
        hostStyle: "muse",
        // A hosted default so MCPJam's simulated chat runs out of the box; the
        // client's own model never crosses the MCP wire.
        modelId: "anthropic/claude-haiku-5.5",
        temperature: 1.0,
        requireToolApproval: false,
      });
      // Bare client: an empty capabilities object and no UI extension.
      base.clientCapabilities = {};
      base.hostCapabilitiesOverride = {};
      base.mcpProfile = {
        profileVersion: 1,
        initialize: {
          supportedProtocolVersions: ["2025-11-25"],
          clientInfo: { name: "muse-custom-connector", version: "1" },
        },
        apps: { mcpAppsOverrides: MCP_APPS_NO_CLAIMS },
      };
      return base;
    },
  },
  {
    id: "grokbot",
    label: "Grokbot",
    description: "Grokbot MCP client. Form elicitation and MCP Apps widgets.",
    seed: () => {
      const base = emptyHostConfigInputV2({
        hostStyle: "grokbot",
        // A hosted default so MCPJam's simulated chat runs out of the box; the
        // client's own model never crosses the MCP wire.
        modelId: "anthropic/claude-haiku-5.5",
        temperature: 1.0,
        requireToolApproval: false,
        progressiveToolDiscovery: true,
      });
      // Its connector sends Cursor CLI's handshake: `Cursor` 1.0.0 with form
      // elicitation and the MCP UI extension. It renders widgets.
      base.clientCapabilities = {
        elicitation: { form: {} },
        extensions: {
          [MCP_UI_EXTENSION_ID]: { mimeTypes: [MCP_UI_RESOURCE_MIME_TYPE] },
        },
      };
      base.hostCapabilitiesOverride = {};
      base.mcpProfile = {
        profileVersion: 1,
        // It opened the standalone GET SSE stream. `refetches` stays absent:
        // probe-list-changed was not run.
        toolListChanged: { listens: true },
        initialize: {
          supportedProtocolVersions: ["2025-11-25"],
          clientInfo: { name: "Cursor", version: "1.0.0" },
        },
        // The probe recorded no widget, so no MCP Apps value is measured.
        // Empty, so caniuse shows each one as not yet tested.
        apps: { mcpAppsOverrides: {} },
      };
      return base;
    },
  },
];

export const DEFAULT_HOST_TEMPLATE_ID: HostTemplateId = "mcpjam";

export function seedFromHostTemplate(
  id: HostTemplateId,
  opts?: SeedHostTemplateOptions
): SeededHostConfigInput {
  const template = HOST_TEMPLATES.find((t) => t.id === id) ?? HOST_TEMPLATES[0];
  return {
    ...template.seed(opts),
    runUnloadedToolCalls: template.id !== "vscode",
  };
}

export const seedHostTemplate = seedFromHostTemplate;
