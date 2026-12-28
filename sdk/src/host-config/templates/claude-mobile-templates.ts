/**
 * Claude for iOS and Android. Templates of their own because the App runs in
 * the phone's webview, not in claude.ai.
 *
 * The connector side is shared with every Claude surface: tools are listed
 * and called by Claude's cloud client, not by the phone. Those facts (the
 * `claude-ai` handshake, sign-in trigger, pagination) are copied from the
 * `claude` template. Each device's entry holds what its own run measured.
 * Kept in lockstep with the backend template.
 */
import { emptyHostConfigInputV2 } from "./empty-input.js";
import type { HostTemplate } from "./seed-host-template.js";

type ClaudeStyles = {
  variables: Record<string, string>;
  css: { fonts: string };
};

type ClaudeMobileDevice = {
  id: "claude-ios" | "claude-android";
  label: string;
  description: string;
  theme: "light" | "dark";
  containerWidth: number;
  safeAreaInsets: { top: number; right: number; bottom: number; left: number };
  hostInfo: { name: string; version: string };
  permissionsAllow: { microphone?: boolean; clipboardWrite?: boolean };
  observed: {
    hostContextChanged?: true;
    resourceTeardown?: true;
    websocket?: true;
  };
  downloadFile: boolean;
};

// Run VBPF-C9H2: claude-ios 1.261202.19 on iOS 18.7 (iPhone).
const IOS: ClaudeMobileDevice = {
  id: "claude-ios",
  label: "Claude iOS",
  description: "The Claude iPhone app. claude.ai's widget host in a webview.",
  theme: "dark",
  // Declared 430 wide; the View measured 398 and could not grow wider.
  containerWidth: 430,
  // Declared zero on every edge, and the View resolved zero too.
  safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  hostInfo: { name: "claude-ios", version: "1.261202.19" },
  // Microphone moved from blocked to `prompt` between the control and
  // declared runs. Clipboard write is left out: WebKit exposes no permission
  // state for it, so the probe could not measure it.
  permissionsAllow: { microphone: true },
  // No `host-context-changed` or teardown was seen. Rotating the phone
  // resized the View without a `host-context-changed`, which shows only that
  // the host does not send one on resize. WebSocket is absent because the
  // control run could not settle it.
  observed: {},
  downloadFile: false,
};

// Run R0AM-T0FE: 1.261207.19 on Android 16 (Honor BRP-NX3).
const ANDROID: ClaudeMobileDevice = {
  id: "claude-android",
  label: "Claude Android",
  description: "The Claude Android app. claude.ai's widget host in a webview.",
  theme: "light",
  // Declared 337 wide; the View measured 336 and could not grow wider.
  containerWidth: 337,
  // Declared by the host. The View itself resolved zero for
  // `env(safe-area-inset-*)`, so the host pads the frame rather than passing
  // the insets through.
  safeAreaInsets: { top: 16, right: 20, bottom: 20, left: 20 },
  hostInfo: { name: "ClaudeAndroid", version: "1.261207.19" },
  // Both moved from blocked to available between the control and declared
  // runs (microphone `prompt`, clipboard write `granted`).
  permissionsAllow: { microphone: true, clipboardWrite: true },
  observed: {
    // Rotating the phone sent one `host-context-changed`.
    hostContextChanged: true,
    // Backgrounding the App ended with `ui/resource-teardown`: the host
    // destroyed the View instead of resuming it.
    resourceTeardown: true,
    websocket: true,
  },
  downloadFile: true,
};

function claudeMobileTemplate(
  device: ClaudeMobileDevice,
  claudeStyles: ClaudeStyles
): HostTemplate {
  return {
    id: device.id,
    label: device.label,
    description: device.description,
    seed: (opts) => {
      const base = emptyHostConfigInputV2({
        hostStyle: device.id,
        modelId: "anthropic/claude-haiku-5.5",
        temperature: 1.0,
        requireToolApproval: false,
      });
      // Claude's default Tool access mode is Auto, represented by omission.
      delete base.progressiveToolDiscovery;
      base.hostContext = {
        theme: opts?.theme ?? device.theme,
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen"],
        containerDimensions: { width: device.containerWidth, maxHeight: 5000 },
        locale: "en-US",
        timeZone: "America/Los_Angeles",
        // The App sends its own name and version, not the webview's user agent.
        userAgent: `${device.id}/${device.hostInfo.version}`,
        platform: "mobile",
        deviceCapabilities: { touch: true, hover: false },
        safeAreaInsets: device.safeAreaInsets,
        // Both apps match claude.ai's variables except the font stacks:
        // `anthropic-sans` before a bare `sans-serif`, and the system
        // monospace.
        styles: {
          variables: {
            ...claudeStyles.variables,
            "--font-sans": '"anthropic-sans", sans-serif',
            "--font-mono": "ui-monospace, monospace",
          },
          css: claudeStyles.css,
        },
      };
      base.mcpProfile = {
        profileVersion: 1,
        mcpProtocolVersion: "auto",
        // Same cloud connector as the `claude` template, which walked page
        // two of tools/list.
        paginationTraversal: "full",
        // From Claude's published connector docs, as on the `claude` template.
        unauthorizedChallengeTrigger: "bearer-header",
        initialize: {
          supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
          clientInfo: { name: "claude-ai", version: "0.1.0" },
        },
        apps: {
          uiInitialize: { hostInfo: device.hostInfo },
          sandbox: {
            csp: {
              mode: "declared",
              // Same baseline as the web app: `esm.sh` loaded undeclared was
              // blocked for every resource kind, and Claude adds
              // `assets.claude.ai` to the App's `resource-src` itself.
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
            // The frame's `allow` is `microphone *; clipboard-write *`.
            permissions: { mode: "custom", allow: device.permissionsAllow },
            sandboxAttrs: ["allow-forms"],
            // Same `<hash>.claudemcpcontent.com` origin and inner iframe
            // sandboxed `allow-scripts allow-same-origin allow-forms` as the
            // web app.
            sameOriginAppIframe: true,
            // All three storage APIs were available inside the widget sandbox.
            browserStorage: {
              localStorage: true,
              sessionStorage: true,
              indexedDB: true,
            },
          },
          mcpAppsOverrides: {
            safeAreaInsets: true,
            availableDisplayModes: ["inline", "fullscreen"],
            // `toolInputPartial`, `toolCancelled` and `requestTeardown` are
            // absent, NOT false: neither run saw them.
            ...(device.observed.hostContextChanged && {
              hostContextChanged: true,
            }),
            ...(device.observed.resourceTeardown && { resourceTeardown: true }),
            toolInfo: true,
            openLinks: true,
            serverTools: true,
            serverResources: true,
            logging: true,
            updateModelContext: true,
            message: true,
            sandboxPermissions: true,
            // Measured, unlike the web template's doc-based `true`: the
            // declared frame origin stayed blocked, and
            // `hostCapabilities.sandbox.csp` came back with `frameDomains: []`.
            cspFrameDomains: false,
            cspBaseUriDomains: false,
            cspConnectDomains: {
              fetch: true,
              xhr: true,
              ...(device.observed.websocket && { websocket: true }),
            },
            cspResourceDomains: {
              script: true,
              stylesheet: true,
              image: true,
              font: true,
              media: true,
            },
            // All five ContentBlock kinds reached the widget unchanged and
            // `structuredContent` was forwarded.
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
            // Android advertises `downloadFile`; iOS does not.
            downloadFile: device.downloadFile,
            widgetDisplayModeRequests: "accept",
          },
        },
      };
      return base;
    },
  };
}

export function claudeMobileTemplates(
  claudeStyles: ClaudeStyles
): HostTemplate[] {
  return [
    claudeMobileTemplate(IOS, claudeStyles),
    claudeMobileTemplate(ANDROID, claudeStyles),
  ];
}
