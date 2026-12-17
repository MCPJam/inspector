import type { McpUiStyles } from "@modelcontextprotocol/ext-apps/app-bridge";
import {
  GITHUB_COPILOT_FONT_CSS,
  getGithubCopilotStyleVariables,
} from "@mcpjam/sdk/host-config/templates";
import githubCopilotLogoDark from "/github_copilot_logo_dark.png";
import githubCopilotLogoLight from "/github_copilot_logo_light.png";
import githubDesktopLogoDark from "/github_desktop_logo_dark.png";
import githubDesktopLogoLight from "/github_desktop_logo_light.png";
import { UIType } from "@/lib/mcp-ui/mcp-apps-utils";
import {
  CHATGPT_FONT_CSS,
  CHATGPT_PLATFORM,
  getChatGPTStyleVariables,
} from "@/config/chatgpt-client-context";
import { HOST_STYLE_CAPABILITIES } from "@/shared/host-style-capabilities";
import type { HostStyleDefinition } from "./types";

export function githubCopilotStyles(
  base: HostStyleDefinition["chatUi"],
): HostStyleDefinition[] {
  const cliMark = {
    logoSrc: githubCopilotLogoLight,
    logoSrcByTheme: {
      light: githubCopilotLogoLight,
      dark: githubCopilotLogoDark,
    },
  };
  // Desktop uses the GitHub mark. The CLI keeps the Copilot headphones.
  const desktopMark = {
    logoSrc: githubDesktopLogoLight,
    logoSrcByTheme: {
      light: githubDesktopLogoLight,
      dark: githubDesktopLogoDark,
    },
  };
  return [
    {
      id: "github-copilot",
      mcp: {
        protocolOverride: UIType.MCP_APPS,
        platform: "desktop",
        fontCss: GITHUB_COPILOT_FONT_CSS,
        ...HOST_STYLE_CAPABILITIES["github-copilot"],
        // The bridge type requires a complete palette. Preserve the 69 keys
        // Desktop supplied so apps still exercise their own fallback values.
        resolveStyleVariables: () => {
          const captured: Partial<McpUiStyles> = getGithubCopilotStyleVariables();
          return captured as McpUiStyles;
        },
      },
      chatUi: {
        ...base,
        ...desktopMark,
        label: "GitHub Copilot Desktop",
        shortLabel: "GitHub Copilot Desktop",
        pickerDescription: "Inline and fullscreen MCP Apps on macOS",
      },
    },
    {
      id: "copilot-cli",
      mcp: {
        protocolOverride: UIType.MCP_APPS,
        platform: CHATGPT_PLATFORM,
        fontCss: CHATGPT_FONT_CSS,
        ...HOST_STYLE_CAPABILITIES["copilot-cli"],
        resolveStyleVariables: getChatGPTStyleVariables,
      },
      chatUi: {
        ...base,
        ...cliMark,
        label: "GitHub Copilot CLI",
        shortLabel: "GitHub Copilot CLI",
        pickerDescription: "GitHub Copilot CLI in a hosted sandbox",
      },
    },
  ];
}
