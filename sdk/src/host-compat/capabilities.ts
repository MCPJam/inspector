import type { McpAppsCapabilities } from "../host-config/types.js";

/**
 * SEP-1865 MCP Apps capability matrices per host, relocated from the inspector
 * (`client/src/lib/client-styles/built-ins.ts`) so the SDK owns the
 * compatibility facts. These are the SAME presets the playground uses to
 * emulate each host, so the verdict never drifts from the emulation.
 *
 * Best-effort: probe-captured or vendor-published where noted in the inspector;
 * treat as starting points. The compat engine reads only the boolean capability
 * dimensions (serverTools, message, …); display-mode / behavior keys are carried
 * for fidelity but don't affect verdicts.
 *
 * Exported deeply frozen: `buildMarketHostProfiles` reads these module-level
 * constants, so a consumer mutating one (they're shared) would otherwise poison
 * verdicts process-wide. Callers needing to edit one should copy it first.
 */
function frozen(matrix: McpAppsCapabilities): McpAppsCapabilities {
  if (Array.isArray(matrix.availableDisplayModes)) {
    Object.freeze(matrix.availableDisplayModes);
  }
  if (matrix.cspConnectDomains) Object.freeze(matrix.cspConnectDomains);
  if (matrix.cspResourceDomains) Object.freeze(matrix.cspResourceDomains);
  return Object.freeze(matrix);
}

/** Full surface — every dimension on. Claude's baseline. */
export const MCP_APPS_FULL: McpAppsCapabilities = frozen({
  availableDisplayModes: ["inline", "fullscreen", "pip"],
  toolInputPartial: true,
  toolCancelled: true,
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
  cspFrameDomains: true,
  cspBaseUriDomains: true,
  resourcePrefersBorder: true,
  downloadFile: true,
  requestTeardown: true,
  // The everything-on baseline; MCPJam itself declares them.
  safeAreaInsets: true,
  widgetDisplayModeRequests: "accept",
});

/** Claude web — full bridge surface with probe-captured CSP behavior. */
export const MCP_APPS_CLAUDE: McpAppsCapabilities = frozen({
  ...MCP_APPS_FULL,
  availableDisplayModes: ["inline", "fullscreen"],
  // From Claude's embedded-sites doc, not a probe: the origins a view declares
  // in `_meta.ui.csp.frameDomains` load once a Verified listing or the user
  // allows them
  // (https://claude.com/docs/connectors/building/mcp-apps/embedded-sites).
  cspFrameDomains: true,
  cspBaseUriDomains: false,
  cspConnectDomains: { fetch: true, xhr: true, websocket: true },
  cspResourceDomains: {
    script: true,
    stylesheet: true,
    image: true,
    font: true,
    media: true,
  },
  requestTeardown: false,
  // Measured 2026-09-02: a uniform 12px inset on every edge.
  safeAreaInsets: true,
});

/**
 * ChatGPT — full bridge surface with probe-captured CSP behavior.
 *
 * `connect-src` is ONE directive, so its three subtypes cannot diverge. The
 * 2026-08-19 probe declared `wss://ws.postman-echo.com` and it connected while
 * the undeclared `wss://echo.websocket.org` took a real connect-src violation
 * — no host baseline carries a Postman echo endpoint, so ChatGPT honors the
 * declared connect list. The fetch/xhr canaries are blocked too, and the
 * catalog row carries no connect or resource baseline.
 *
 * The 2026-08-23 paired probe (captured 2026-08-24Z) loaded every resource
 * subtype from `fastly.jsdelivr.net`, an origin the widget declared, in the
 * treatment fixture, so the resource declaration is honored.
 */
export const MCP_APPS_CHATGPT: McpAppsCapabilities = frozen({
  ...MCP_APPS_FULL,
  toolInfo: false,
  cspConnectDomains: { fetch: true, xhr: true, websocket: true },
  cspResourceDomains: {
    script: true,
    stylesheet: true,
    image: true,
    font: true,
    media: true,
  },
  // `ui/initialize` advertises `downloadFile`. Mirrors the catalog's `chatgpt`
  // row.
  downloadFile: true,
  requestTeardown: false,
  // The 2026-09-29 capture (ChatGPT web) sends `hostContext.safeAreaInsets`
  // (all 0) and offers only inline + fullscreen — the `pip` inherited from
  // MCP_APPS_FULL was never observed.
  safeAreaInsets: true,
  availableDisplayModes: ["inline", "fullscreen"],
});

/** Mistral Le Chat — Apps-side `ui/initialize` evidence (no pip / download / teardown). */
export const MCP_APPS_MISTRAL: McpAppsCapabilities = frozen({
  ...MCP_APPS_FULL,
  availableDisplayModes: ["inline", "fullscreen"],
  toolCancelled: false,
  resourceTeardown: false,
  toolInfo: false,
  cspFrameDomains: false,
  cspBaseUriDomains: false,
  resourcePrefersBorder: false,
  downloadFile: false,
  requestTeardown: false,
  // Correction: sent on 2026-12-17, all four 0. 2026-09-02 omitted it.
  safeAreaInsets: true,
});

/** Cursor probe (3.14.27; re-confirmed on 3.21.16) — full minus updateModelContext + message. */
export const MCP_APPS_CURSOR: McpAppsCapabilities = frozen({
  ...MCP_APPS_FULL,
  availableDisplayModes: ["inline"],
  updateModelContext: false,
  message: false,
  cspConnectDomains: { fetch: true, xhr: true, websocket: true },
  cspResourceDomains: {
    script: true,
    stylesheet: true,
    image: true,
    font: true,
    media: true,
  },
  // Both explicit false per the catalog row this matrix mirrors. downloadFile
  // was flipped 2026-08-26: it is absent from Cursor's hostCapabilities.
  downloadFile: false,
  requestTeardown: false,
  // Measured 2026-09-02: the key is absent from hostContext entirely.
  safeAreaInsets: false,
});

/** Goose Desktop supports widget tool calls and live theme changes. */
export const MCP_APPS_GOOSE: McpAppsCapabilities = frozen({
  availableDisplayModes: ["inline", "fullscreen", "pip"],
  toolInputPartial: false,
  toolCancelled: false,
  hostContextChanged: true,
  resourceTeardown: false,
  toolInfo: true,
  openLinks: true,
  serverTools: true,
  // Advertised on 2026-12-17.
  serverResources: true,
  logging: true,
  updateModelContext: false,
  message: true,
  sandboxPermissions: false,
  // 2026-12-17 paired run: every origin loaded only once declared.
  cspFrameDomains: true,
  cspBaseUriDomains: true,
  cspConnectDomains: { fetch: true, xhr: true, websocket: true },
  cspResourceDomains: {
    script: true,
    stylesheet: true,
    image: true,
    font: true,
    media: true,
  },
  resourcePrefersBorder: true,
  downloadFile: false,
  requestTeardown: false,
  // Measured 2026-12-17: sent, all four 0.
  safeAreaInsets: true,
  widgetDisplayModeRequests: "accept",
});

/** Microsoft 365 Copilot — published component-bridge table. */
export const MCP_APPS_COPILOT: McpAppsCapabilities = frozen({
  availableDisplayModes: ["inline", "fullscreen"],
  toolInputPartial: false,
  toolCancelled: false,
  hostContextChanged: false,
  resourceTeardown: false,
  toolInfo: false,
  openLinks: true,
  serverTools: true,
  serverResources: false,
  logging: false,
  updateModelContext: true,
  message: true,
  sandboxPermissions: false,
  cspFrameDomains: false,
  cspBaseUriDomains: false,
  resourcePrefersBorder: false,
  downloadFile: false,
  requestTeardown: false,
  // The Microsoft 365 Copilot web probe: the key is absent from hostContext.
  safeAreaInsets: false,
  widgetDisplayModeRequests: "accept",
});

/** Slackbot — probe-captured from Slackbot's `ui/initialize` (2026-06-24). No
 * updateModelContext / message / downloadFile; no pip. Mirrors the slack host
 * template's `mcpAppsOverrides` in `seed-host-template.ts`. */
export const MCP_APPS_SLACK: McpAppsCapabilities = frozen({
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
  updateModelContext: false,
  message: false,
  sandboxPermissions: false,
  cspFrameDomains: false,
  cspBaseUriDomains: false,
  resourcePrefersBorder: false,
  downloadFile: false,
  requestTeardown: false,
  // Measured 2026-09-03, both themes: the key is absent entirely.
  safeAreaInsets: false,
  widgetDisplayModeRequests: "accept",
});

/**
 * Gemini, from its first capture. Mirrors the catalog's
 * `gemini` row.
 *
 * The notable shape here: the host enforces CSP against the widget's
 * declaration (every connect and resource subtype, the frame directive and,
 * from 2026-12-17, `base-uri` honored it) while advertising NO `sandbox`
 * capability at all, which is why `sandboxPermissions` is false beside true
 * CSP values. `updateModelContext` and `downloadFile` are absent from
 * `hostCapabilities`, which is a positive signal rather than an unasked
 * question. `serverTools` was advertised on 2026-12-17.
 */
export const MCP_APPS_GEMINI: McpAppsCapabilities = frozen({
  availableDisplayModes: ["inline", "fullscreen", "pip"],
  toolInfo: true,
  openLinks: true,
  logging: true,
  message: true,
  serverResources: true,
  serverTools: true,
  updateModelContext: false,
  downloadFile: false,
  sandboxPermissions: false,
  cspFrameDomains: true,
  cspBaseUriDomains: true,
  resourcePrefersBorder: true,
  // Absent from `hostContext` entirely.
  safeAreaInsets: false,
  widgetDisplayModeRequests: "accept",
});

/** VS Code 1.130.0 — captured from a live VS Code MCP Apps host probe on
 * 2026-07-23. Advertises typed updateModelContext, downloadFile, and
 * host-context changes; 1.148.0 adds fullscreen. Unexercised
 * behavior deliberately retains the existing emulator defaults. */
export const MCP_APPS_VSCODE: McpAppsCapabilities = frozen({
  availableDisplayModes: ["inline", "fullscreen"],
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
  resourcePrefersBorder: true,
  downloadFile: true,
  requestTeardown: true,
  // Measured 2026-09-02: the key is absent from hostContext entirely.
  safeAreaInsets: false,
  widgetDisplayModeRequests: "accept",
});

/** Spec-default "no claims" — every advertise key off. Fallback baseline. */
export const MCP_APPS_NO_CLAIMS: McpAppsCapabilities = frozen({
  availableDisplayModes: ["inline"],
  toolInputPartial: false,
  toolCancelled: false,
  hostContextChanged: false,
  resourceTeardown: false,
  toolInfo: false,
  openLinks: false,
  serverTools: false,
  serverResources: false,
  logging: false,
  updateModelContext: false,
  message: false,
  sandboxPermissions: false,
  cspFrameDomains: false,
  cspBaseUriDomains: false,
  resourcePrefersBorder: false,
  downloadFile: false,
  requestTeardown: false,
  // No MCP Apps view at all, so no hostContext to carry them.
  safeAreaInsets: false,
  widgetDisplayModeRequests: "accept",
});
