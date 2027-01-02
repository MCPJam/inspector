export interface InspectorClientRuntimeConfig {
  convexUrl?: string;
  convexSiteUrl?: string;
  workosClientId?: string;
  workosApiHostname?: string;
  doNotTrack?: boolean;
  signupCampaignAppOrigin?: string;
  signupCampaignWebsiteOrigins?: string;
  sandboxOrigin?: string;
  platformAgentDisabled?: boolean;
  publicOrigin?: string;
}

declare global {
  interface Window {
    __MCP_RUNTIME_CONFIG__?: InspectorClientRuntimeConfig;
  }
}

export function getRuntimeConfig(): InspectorClientRuntimeConfig | null {
  if (typeof window === "undefined") {
    return null;
  }

  const runtimeConfig = window.__MCP_RUNTIME_CONFIG__;
  if (!runtimeConfig || typeof runtimeConfig !== "object") {
    return null;
  }

  return runtimeConfig;
}

function getNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function getRuntimeConvexUrl(): string | undefined {
  return getNonEmptyString(getRuntimeConfig()?.convexUrl);
}

export function getRuntimeConvexSiteUrl(): string | undefined {
  return getNonEmptyString(getRuntimeConfig()?.convexSiteUrl);
}

/**
 * WorkOS AuthKit client id, served by the document rather than inlined at build
 * time. See `getInspectorClientRuntimeConfig` in `server/env.ts` for why this
 * moved off `import.meta.env`.
 */
export function getRuntimeWorkosClientId(): string | undefined {
  return getNonEmptyString(getRuntimeConfig()?.workosClientId);
}

/**
 * Host AuthKit API calls are sent to. Must share a registrable domain with the
 * app origin, or the WorkOS session cookie is third-party and the refresh call
 * arrives with no credential.
 */
export function getRuntimeWorkosApiHostname(): string | undefined {
  return getNonEmptyString(getRuntimeConfig()?.workosApiHostname);
}

/**
 * The server's `MCPJAM_SANDBOX_ORIGIN`. Read through `SANDBOX_ORIGIN` in
 * `config.ts`, which validates it and falls back to the build-time origin.
 */
export function getRuntimeSandboxOrigin(): string | undefined {
  return getNonEmptyString(getRuntimeConfig()?.sandboxOrigin);
}

export function browserAnalyticsOptedOut(): boolean {
  return getRuntimeDoNotTrack() || (typeof navigator !== "undefined" && (
    navigator.doNotTrack === "1" ||
    (navigator as Navigator & {globalPrivacyControl?: boolean}).globalPrivacyControl === true
  ));
}

/**
 * The server's `DO_NOT_TRACK`, served with the document so one bundle serves
 * installs that opt out and ones that do not. Set, the browser initializes
 * Sentry disabled and PostHog opted out with no remote loading; feature flags
 * still arrive from the server, which answers them without PostHog.
 */
export function getRuntimeDoNotTrack(): boolean {
  return getRuntimeConfig()?.doNotTrack === true;
}

/** Match the browser signals PostHog checks with respect_dnt enabled. */
export function browserDoNotTrack(): boolean {
  if (getRuntimeDoNotTrack()) return true;
  if (typeof navigator === "undefined") return false;
  return [
    navigator.doNotTrack,
    "msDoNotTrack" in navigator && navigator.msDoNotTrack,
    "globalPrivacyControl" in navigator && navigator.globalPrivacyControl,
    typeof window !== "undefined" && "doNotTrack" in window && window.doNotTrack,
  ].some(
    (value) =>
      value === true ||
      value === 1 ||
      value === "1" ||
      value === "true" ||
      value === "yes",
  );
}

/**
 * False when the server runs with `MCPJAM_PLATFORM_AGENT=off`: its agent
 * routes refuse, so every entry point to the MCPJam agent is hidden. Read at
 * render time, so a component reads the document it was rendered in.
 */
export function isPlatformAgentEnabled(): boolean {
  return getRuntimeConfig()?.platformAgentDisabled !== true;
}

/**
 * The deployment's configured public origin (`MCPJAM_HOSTED_ORIGIN`,
 * `MCPJAM_PUBLIC_ORIGIN`, or `MCPJAM_INSPECTOR_PUBLIC_URL`), when set on the
 * server.
 */
export function getRuntimePublicOrigin(): string | undefined {
  return getNonEmptyString(getRuntimeConfig()?.publicOrigin);
}
