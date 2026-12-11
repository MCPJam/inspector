/**
 * ChatGPT for iOS and Android. Templates of their own because the App runs in
 * the phone's webview, not in chatgpt.com.
 *
 * The connector is the `chatgpt` template's: both phones discovered the
 * server as `openai-mcp` 1.0.0 with the same capabilities, so the handshake,
 * the sign-in trigger and the protocol versions are copied from that
 * template. The widget host is measured except where a comment says a value
 * is carried over, and both runs agreed on everything except what each
 * device's entry holds. Kept in lockstep with the backend template.
 */
import { emptyHostConfigInputV2 } from "./empty-input.js";
import type { HostTemplate } from "./seed-host-template.js";
import { MCPJAM_EVENTS_EXTENSION_ID } from "../events-support.js";

type ChatGptMobileDevice = {
  id: "chatgpt-ios" | "chatgpt-android";
  label: string;
  description: string;
  containerMaxWidth: number;
  permissionsAllow: { microphone?: boolean; clipboardWrite?: boolean };
  observed: {
    hostContextChanged?: true;
    websocket?: true;
  };
};

// Run G25Z-SCZS: ChatGPT on iOS 18.7 (iPhone).
const IOS: ChatGptMobileDevice = {
  id: "chatgpt-ios",
  label: "ChatGPT iOS",
  description: "The ChatGPT iPhone app's widget host.",
  // Declared as `maxWidth` only; the View measured 352 and could not grow
  // wider.
  containerMaxWidth: 354,
  // Microphone moved from blocked to `prompt` between the control and
  // declared runs. Clipboard write is left out: WebKit exposes no permission
  // state for it, so the probe could not measure it.
  permissionsAllow: { microphone: true },
  // No `host-context-changed` was seen: the keyboard covered the View without
  // one, and rotation was not run because the app stays in portrait.
  // WebSocket is absent because the control run could not settle it.
  observed: {},
};

// Run 4M9N-SNSB: ChatGPT on Android 16 (Infinix X6886).
const ANDROID: ChatGptMobileDevice = {
  id: "chatgpt-android",
  label: "ChatGPT Android",
  description: "The ChatGPT Android app's widget host.",
  // Declared as `maxWidth` only; the View measured 370 and could not grow
  // wider.
  containerMaxWidth: 371,
  // Clipboard write moved from blocked to `granted` between the control and
  // declared runs. Microphone read `declared-denied`: the frame's `allow`
  // lists it, but the webview's permissions policy turns it off.
  permissionsAllow: { clipboardWrite: true },
  observed: {
    // Rotating the phone sent one `host-context-changed`.
    hostContextChanged: true,
    websocket: true,
  },
};

// The phones' own baseline, unlike the web app's: the undeclared
// `cdn.jsdelivr.net` and `unpkg.com` canaries and `esm.sh` all loaded for
// fetch, xhr and every resource kind, while `fastly.jsdelivr.net` stayed
// blocked until it was declared.
const MOBILE_BASELINE_ORIGINS = [
  "'self'",
  "https://cdn.jsdelivr.net",
  "https://unpkg.com",
  "https://esm.sh",
];

function chatgptMobileTemplate(device: ChatGptMobileDevice): HostTemplate {
  return {
    id: device.id,
    label: device.label,
    description: device.description,
    seed: (opts) => {
      const base = emptyHostConfigInputV2({
        hostStyle: device.id,
        modelId: "openai/gpt-6-luna",
        temperature: 0.7,
        requireToolApproval: false,
        progressiveToolDiscovery: true,
      });
      // Both runs: the same capabilities the `chatgpt` template sends.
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
        // Both phones were captured in dark.
        theme: opts?.theme ?? "dark",
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen"],
        containerDimensions: { maxWidth: device.containerMaxWidth },
        locale: "en-US",
        timeZone: "America/Los_Angeles",
        // The App sends `chatgpt`, not the webview's user agent.
        userAgent: "chatgpt",
        platform: "mobile",
        deviceCapabilities: { touch: true, hover: false },
        // Declared zero on every edge, and the View resolved zero too.
        safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      };
      base.mcpProfile = {
        profileVersion: 1,
        // MCPJam policy, not a probe result: Events delivery follows the
        // account (Personal vs Work), not the device. Both phones are Personal
        // ChatGPT, which receives no events, as on the `chatgpt` template.
        extensions: {
          [MCPJAM_EVENTS_EXTENSION_ID]: {},
        },
        mcpProtocolVersion: "auto",
        // Both runs followed `nextCursor` and fetched page two of tools/list.
        paginationTraversal: "full",
        // From OpenAI's published Apps SDK auth docs, as on the chatgpt
        // template.
        toolResultAuthChallenge: "prompt",
        initialize: {
          supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
          clientInfo: { name: "openai-mcp", version: "1.0.0" },
        },
        apps: {
          // ChatGPT's product preset, not a probe result: the `chatgpt`
          // template's values. Composer mentions and the file extensions are
          // desktop features.
          pluginExtensions: {
            capabilities: {
              fileResources: false,
              fileViewers: false,
              localFiles: false,
              mentions: false,
            },
            enabled: true,
          },
          uiInitialize: {
            hostInfo: { name: "chatgpt", version: "0.0.1" },
          },
          mcpAppsOverrides: {
            safeAreaInsets: true,
            availableDisplayModes: ["inline", "fullscreen"],
            // `toolInputPartial`, `toolCancelled`, `resourceTeardown` and
            // `requestTeardown` are absent, NOT false: neither run saw them.
            ...(device.observed.hostContextChanged && {
              hostContextChanged: true,
            }),
            toolInfo: true,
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
            // Absent from `hostCapabilities` on both phones.
            downloadFile: false,
            widgetDisplayModeRequests: "accept",
          },
          compatRuntime: {
            openaiApps: true,
            // These methods are undefined on `window.openai` on both phones.
            openaiAppsOverrides: {
              selectFiles: false,
              setOpenInAppUrl: false,
              notifyIntrinsicHeight: false,
            },
          },
          sandbox: {
            csp: {
              mode: "declared",
              // The undeclared frame canaries took a real violation. `data:`
              // and `blob:` are carried over from the `chatgpt` template; the
              // phones were not probed for them.
              cspDirectives: {
                "connect-src": [...MOBILE_BASELINE_ORIGINS],
                "script-src": [...MOBILE_BASELINE_ORIGINS],
                "style-src": [...MOBILE_BASELINE_ORIGINS],
                "img-src": [...MOBILE_BASELINE_ORIGINS],
                "font-src": [...MOBILE_BASELINE_ORIGINS],
                "media-src": [...MOBILE_BASELINE_ORIGINS],
                "frame-src": ["'self'", "data:", "blob:"],
              },
            },
            // The frame's `allow` is `clipboard-write 'self'; … microphone
            // 'self'` on both phones.
            permissions: {
              mode: "custom",
              allow: { ...device.permissionsAllow },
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
            // Same `web-sandbox.oaiusercontent.com` origin and inner iframe
            // sandbox as the web app, `allow-same-origin` included.
            sameOriginAppIframe: true,
          },
        },
      };
      return base;
    },
  };
}

export function chatgptMobileTemplates(): HostTemplate[] {
  return [chatgptMobileTemplate(IOS), chatgptMobileTemplate(ANDROID)];
}
