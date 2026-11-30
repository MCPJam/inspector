/**
 * Match a URL against one CSP host-source expression, at origin granularity:
 * scheme (when given), host (with `*.` wildcard subdomains), and port. Paths
 * in host-sources are deliberately ignored — the real CSP inside the widget
 * iframe still enforces them; this gate only decides whether the request may
 * leave the harness at all. Quoted keywords (`'self'`, `'unsafe-inline'`, …)
 * never match: "self" for a srcdoc widget is the loopback host page, which
 * the gate's standing rules already cover.
 *
 * Scheme handling mirrors CSP: a scheme-only source (`https:`) allows any
 * host on that scheme; a scheme-less host-source matches http(s)/ws(s).
 */
export function cspSourceMatchesUrl(source: string, url: URL): boolean {
  const src = source.trim();
  if (!src || src.startsWith("'")) return false;

  // Scheme-only source, e.g. "https:".
  if (/^[a-z][a-z0-9+.-]*:$/i.test(src)) {
    return url.protocol.toLowerCase() === src.toLowerCase();
  }

  let scheme: string | undefined;
  let rest = src;
  const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\//i.exec(src);
  if (schemeMatch) {
    scheme = `${schemeMatch[1].toLowerCase()}:`;
    rest = src.slice(schemeMatch[0].length);
  }
  const slash = rest.indexOf("/");
  if (slash !== -1) rest = rest.slice(0, slash);
  if (!rest) return false;

  let port: string | undefined;
  let hostPattern = rest;
  const portMatch = /^(.+):(\d+|\*)$/.exec(rest);
  if (portMatch) {
    hostPattern = portMatch[1];
    port = portMatch[2];
  }

  if (scheme) {
    if (url.protocol.toLowerCase() !== scheme) return false;
  } else if (!/^(https?:|wss?:)$/.test(url.protocol)) {
    return false;
  }

  // Port matching (CSP semantics): `*` = any port; an explicit port must equal
  // the URL's port; an OMITTED source port matches only the scheme's default
  // port (so `https://api.example.com` matches `:443`/default but not `:8443`).
  if (port !== "*") {
    const defaultPort =
      url.protocol === "https:" || url.protocol === "wss:" ? "443" : "80";
    const urlPort = url.port || defaultPort;
    if (urlPort !== (port ?? defaultPort)) return false;
  }

  const host = url.hostname.toLowerCase();
  const pattern = hostPattern.toLowerCase();
  if (pattern === "*") return true;
  if (pattern.startsWith("*.")) return host.endsWith(pattern.slice(1));
  return host === pattern;
}

/**
 * Per-render cap on collected diagnostics. `consoleErrors` and
 * `blockedRequests` are WIDGET-controlled — a widget decides what it logs and
 * how many blocked requests it triggers — so without a bound a buggy or hostile
 * widget can grow them without limit: harness memory during the render, and,
 * once persisted, the iteration's Convex document (overflowing its ~1MB limit
 * would drop the whole record for that run). Entries past the cap are dropped
 * after a single sentinel marker; each entry is length-truncated.
 */
export const MAX_DIAGNOSTIC_ENTRIES = 50;
export const MAX_DIAGNOSTIC_ENTRY_CHARS = 2000;

/** Append to a bounded diagnostics array (see {@link MAX_DIAGNOSTIC_ENTRIES}). */
export function pushBoundedDiagnostic(arr: string[], value: string): void {
  if (arr.length > MAX_DIAGNOSTIC_ENTRIES) return;
  if (arr.length === MAX_DIAGNOSTIC_ENTRIES) {
    arr.push("… additional entries suppressed (limit reached)");
    return;
  }
  arr.push(
    value.length > MAX_DIAGNOSTIC_ENTRY_CHARS
      ? `${value.slice(0, MAX_DIAGNOSTIC_ENTRY_CHARS)}…`
      : value,
  );
}

/**
 * Inject a `<meta http-equiv="Content-Security-Policy">` as the FIRST child of
 * `<head>` so the browser enforces the widget's declared policy at directive
 * granularity inside the iframe — the headless analog of the sandbox proxy's
 * CSP injection. First-in-head matters: a meta CSP only governs resources
 * parsed after it, and `guestDoc.write(html)` parses top-down.
 *
 * Falls back to creating a `<head>` (or prepending) when the document omits
 * one, so even minimal widget HTML is governed rather than running unpoliced.
 *
 * `cspContent` is derived from widget-controlled metadata (the declared domain
 * arrays are joined verbatim into the policy), so it is HTML-attribute-escaped
 * before interpolation: a stray `"` must not be able to break out of
 * `content="…"` and truncate or disable the policy we are injecting. A
 * well-formed CSP never contains `&"<>`, so this is a no-op for real policies.
 */
export function injectCspMeta(html: string, cspContent: string, prefix = ""): string {
  const escaped = cspContent
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  const tag = prefix + `<meta http-equiv="Content-Security-Policy" content="${escaped}">`;
  const headOpen = /<head\b[^>]*>/i.exec(html);
  if (headOpen) {
    const at = headOpen.index + headOpen[0].length;
    return html.slice(0, at) + tag + html.slice(at);
  }
  const htmlOpen = /<html\b[^>]*>/i.exec(html);
  if (htmlOpen) {
    const at = htmlOpen.index + htmlOpen[0].length;
    return html.slice(0, at) + `<head>${tag}</head>` + html.slice(at);
  }
  return tag + html;
}

/** Only the trusted host document can frame the generated App views. */
export function retainedAppHostPolicy(policy: string): string {
  return policy.replace(/(?:^|;\s*)frame-src\s+[^;]*/i, "; frame-src https://*.mcpjam-app.invalid");
}
