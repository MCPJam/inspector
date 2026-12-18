import { emptyHostConfigInputV2 } from "./empty-input.js";
import {
  GITHUB_COPILOT_FONT_CSS,
  getGithubCopilotStyleVariables,
} from "./github-copilot-style.js";
import type { HostTemplate } from "./seed-host-template.js";

export const githubCopilotTemplate: HostTemplate = {
  id: "github-copilot",
  label: "GitHub Copilot Desktop",
  description:
    "GitHub Copilot Desktop 1.8.0 on macOS. Inline and fullscreen MCP Apps with a dark theme.",
  seed: () => ({
    ...emptyHostConfigInputV2({
      hostStyle: "github-copilot",
      modelId: "anthropic/claude-haiku-5.5",
      temperature: 0.7,
      requireToolApproval: true,
      // 2026-12-17, checked by hand: the model listed the model-only fixture
      // tool and not the app-only one.
      respectToolVisibility: true,
      progressiveToolDiscovery: false,
    }),
    clientCapabilities: {
      extensions: {
        "io.modelcontextprotocol/tasks": {},
        "io.modelcontextprotocol/ui": {
          mimeTypes: ["text/html;profile=mcp-app"],
        },
      },
      sampling: {},
      elicitation: {
        form: {},
        url: {},
      },
    },
    hostCapabilitiesOverride: {
      experimental: {
        "openai/message": {},
      },
      openLinks: {},
      logging: {},
      serverTools: {},
      serverResources: {},
      message: {
        text: {},
      },
      updateModelContext: {
        text: {},
        structuredContent: {},
      },
      downloadFile: {},
    },
    hostContext: {
      platform: "desktop",
      theme: "dark",
      deviceCapabilities: {
        hover: true,
        touch: false,
      },
      safeAreaInsets: {
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
      },
      locale: "en-US",
      timeZone: "America/Los_Angeles",
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
      containerDimensions: {
        width: 724,
        maxHeight: 6000,
      },
      displayMode: "inline",
      availableDisplayModes: ["inline", "fullscreen"],
      styles: {
        css: { fonts: GITHUB_COPILOT_FONT_CSS },
        variables: getGithubCopilotStyleVariables(),
      },
    },
    mcpProfile: {
      profileVersion: 1,
      paginationTraversal: "full",
      extensions: { "com.mcpjam/tasks": { enabled: true } },
      initialize: {
        clientInfo: {
          name: "github/autopilot",
          version: "1.8.0",
        },
        supportedProtocolVersions: ["2025-11-25"],
      },
      apps: {
        uiInitialize: {
          hostInfo: {
            name: "github-app",
            version: "0.1.0",
          },
        },
        compatRuntime: {
          openaiApps: false,
        },
        sandbox: {
          browserStorage: {
            localStorage: true,
            sessionStorage: true,
            indexedDB: true,
          },
          sameOriginAppIframe: true,
          csp: {
            mode: "declared",
          },
          permissions: {
            mode: "resource-declared",
          },
        },
        // Run NCXM-BCGN, 2026-12-17: a widget call to a model-only tool
        // was refused (-32011).
        blockModelOnlyCalls: true,
        mcpAppsOverrides: {
          toolCancelled: true,
          resourcePrefersBorder: true,
          cspConnectDomains: { fetch: true, xhr: true, websocket: true },
          cspResourceDomains: {
            script: true,
            stylesheet: true,
            image: true,
            font: true,
            media: true,
          },
          hostContextChanged: true,
          resourceTeardown: true,
          toolInfo: true,
          openLinks: true,
          serverTools: true,
          serverResources: true,
          // The widget listed all 17 server resources (2026-12-17).
          serverResourcesList: true,
          logging: true,
          updateModelContext: true,
          // The model saw only the latest of two context updates.
          contextDelivery: true,
          message: true,
          // ui/initialize advertises text only (2026-12-17).
          messageContent: {
            text: true,
            image: false,
            audio: false,
            resource: false,
            resourceLink: false,
          },
          sandboxPermissions: true,
          cspFrameDomains: true,
          cspBaseUriDomains: true,
          downloadFile: true,
          requestTeardown: true,
          safeAreaInsets: true,
          availableDisplayModes: ["inline", "fullscreen"],
          widgetDisplayModeRequests: "accept",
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
      },
    },
    modelVisibleMcpToolResults: {
      structuredContent: "both",
      directContent: { text: true },
      embeddedResources: { text: true },
    },
  }),
};
