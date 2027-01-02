/**
 * The cookie that carries a visitor's analytics choice to the server, so its
 * own events (`captureServerEvent`) follow the same choice the browser's do.
 * The client writes it (client/src/lib/analytics-consent.ts) and the server
 * reads it (server/utils/analytics-consent.ts). Values: "granted", "denied".
 */
export const ANALYTICS_CONSENT_COOKIE = "mcpjam-analytics-consent";
