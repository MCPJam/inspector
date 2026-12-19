/**
 * One place that renders the MCP Apps sandbox-proxy document, for both the
 * local (`/api/apps/...`) and hosted (`/api/web/apps/...`) routes.
 *
 * Two things get templated into the HTML at serve time, and both must agree
 * with the `frame-ancestors` the route sends:
 *
 *   - the recorder shim, so the heavy unit-tested source lives in one TS
 *     module rather than a copy inside the HTML;
 *   - the host origins the proxy will accept messages from. The proxy is a
 *     document that receives untrusted widget HTML over `postMessage` and
 *     relays the widget's messages back out, so it has to know who the host
 *     legitimately is. Only the process knows which origins this deploy
 *     answers as, which is why the list is templated rather than inferred in
 *     the browser.
 */
import {
  HOSTED_MODE,
  MCPJAM_HOSTED_ORIGIN,
  WEB_ALLOWED_ORIGINS,
} from "../../../config.js";
import { MCP_APPS_SANDBOX_PROXY_HTML } from "../SandboxProxyHtml.bundled.js";
import { RECORDER_SHIM_JS } from "./recorder-shim.js";
import { WEBMCP_VIEW_POLYFILL_JS } from "../../../utils/webmcp-view/webmcp-view-polyfill.js";
import { WEBMCP_RELAY_SOURCE } from "../../../utils/webmcp-view/webmcp-relay-source.js";

/**
 * Loopback origins that may frame the proxy and post to it.
 *
 * A port wildcard rather than a fixed port: the Vite dev server, the Hono
 * server and the Electron renderer each pick their own (the renderer's is
 * assigned at runtime), and all three are the host app on the same machine.
 */
export const SANDBOX_PROXY_LOCALHOST_PATTERNS = [
  "http://localhost:*",
  "http://127.0.0.1:*",
  "https://localhost:*",
  "https://127.0.0.1:*",
];

/**
 * Origins the proxy accepts as the host, and the same list the route allows to
 * frame it. One source of truth on purpose: an origin that may frame the proxy
 * but may not talk to it produces a widget that renders and then silently does
 * nothing, which is the least debuggable of the possible mismatches.
 *
 * The list is the origins THIS deployment serves the app from, and nothing
 * else:
 *
 *   - a local inspector: the loopback patterns (the Vite dev server, the Hono
 *     server and the Electron renderer), plus any origin the operator listed
 *     in `WEB_ALLOWED_ORIGINS`;
 *   - a hosted deploy: its own app origin (`MCPJAM_HOSTED_ORIGIN`) plus
 *     `WEB_ALLOWED_ORIGINS`, and no loopback. A hosted app always reaches its
 *     proxy through the deploy's configured sandbox origin, never through a
 *     server on the viewer's machine.
 *
 * `WEB_ALLOWED_ORIGINS` is read directly rather than through `CORS_ORIGINS`,
 * which falls back to a built-in default list. Those defaults exist for CORS
 * on a developer machine, and are not origins this deployment serves.
 *
 * `'self'` is deliberately NOT here. It belongs in `frame-ancestors` (a
 * same-origin fallback deploy is documented), but as a message-sender rule it
 * would admit `location.origin` — and once views get their own per-app
 * subdomains the widget is same-origin with its proxy, so `'self'` would let
 * widget content pose as the host.
 */
export function sandboxProxyHostOriginPatterns(): string[] {
  const patterns = new Set<string>(
    HOSTED_MODE ? [] : SANDBOX_PROXY_LOCALHOST_PATTERNS,
  );
  if (HOSTED_MODE && MCPJAM_HOSTED_ORIGIN.startsWith("https://")) {
    patterns.add(MCPJAM_HOSTED_ORIGIN);
  }
  for (const origin of WEB_ALLOWED_ORIGINS) {
    if (isConfiguredHostOrigin(origin)) {
      patterns.add(origin);
    }
  }
  return Array.from(patterns);
}

/**
 * A configured origin the proxy may treat as the host: `https`, or plain
 * `http` on a loopback host. Plaintext anywhere else is left out, since any
 * network hop could then answer as the host. Loopback `http` is kept so a
 * hosted build run on a developer machine (`npm run dev:hosted`, which lists
 * its own loopback origins) can still render views.
 */
function isConfiguredHostOrigin(origin: string): boolean {
  if (origin.startsWith("https://")) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  return (
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1")
  );
}

/**
 * Loopback sources in the `frame-src` of the document's own CSP (the `<meta>`
 * in sandbox-proxy.html). A local inspector keeps them; a hosted deploy serves
 * the document without them (MJ-014). `*` already admits every network origin,
 * so this changes nothing a hosted widget may frame.
 */
export const SANDBOX_PROXY_LOCAL_FRAME_SOURCES = [
  "http://localhost:*",
  "https://localhost:*",
  "http://127.0.0.1:*",
  "https://127.0.0.1:*",
];

const META_CSP_PATTERN =
  /(http-equiv="Content-Security-Policy"\s+content=")([^"]*)(")/;

/**
 * `html` with the loopback sources removed from the `frame-src` directive of
 * its `<meta>` CSP. Only that one attribute is touched: the document's scripts
 * build CSPs of their own for the inner view, and those are not this policy.
 */
export function withoutLocalFrameSources(html: string): string {
  return html.replace(
    META_CSP_PATTERN,
    (_match, open: string, policy: string, close: string) => {
      const directives = policy.split(";").map((directive) => {
        const tokens = directive.trim().split(/\s+/);
        if (tokens[0] !== "frame-src") return directive;
        const kept = tokens.filter(
          (token) => !SANDBOX_PROXY_LOCAL_FRAME_SOURCES.includes(token),
        );
        return `${directive.startsWith(" ") ? " " : ""}${kept.join(" ")}`;
      });
      return `${open}${directives.join(";")}${close}`;
    },
  );
}

/** The `Content-Security-Policy` the proxy route sends. */
export function buildSandboxProxyFrameAncestors(
  patterns: string[] = sandboxProxyHostOriginPatterns(),
): string {
  return `frame-ancestors 'self' ${patterns.join(" ")}`;
}

let rendered: string | null = null;

type ViewContext = { htmlSha256: string; hostOrigin: string; admissionId: string };

/**
 * The proxy document with both placeholders replaced.
 *
 * Memoized because the inputs are process constants and the HTML is ~40KB.
 * The replacements use replacer FUNCTIONS so a `$&` or `$1` inside the shim
 * source or an origin can never be interpreted as a substitution pattern.
 *
 * Deliberately does not assert the placeholders exist: two route tests stub
 * the bundled module with `"<html></html>"`, and a serving helper that threw
 * on that would turn an unrelated test's fixture into a failure here.
 */
export function renderSandboxProxyHtml(context?: ViewContext): string {
  if (rendered !== null) return rendered.replace('"__MCPJAM_VIEW_CONTEXT__"', () => JSON.stringify(context ?? null));
  const html = proxyHtmlFor(sandboxProxyHostOriginPatterns());
  const result = HOSTED_MODE ? withoutLocalFrameSources(html) : html;
  rendered = result;
  return result.replace('"__MCPJAM_VIEW_CONTEXT__"', () => JSON.stringify(context ?? null));
}

/** The proxy document with every placeholder but the view context filled in. */
function proxyHtmlFor(hostOrigins: string[]): string {
  return MCP_APPS_SANDBOX_PROXY_HTML.replace(
    '"__MCPJAM_RECORDER_SHIM__"',
    () => JSON.stringify(RECORDER_SHIM_JS),
  ).replace('"__MCPJAM_HOST_ORIGINS__"', () =>
    JSON.stringify(hostOrigins),
  ).replace('"__MCPJAM_WEBMCP_POLYFILL__"', () =>
    JSON.stringify(WEBMCP_VIEW_POLYFILL_JS),
  ).replace('/*__MCPJAM_WEBMCP_RELAY__*/', () => WEBMCP_RELAY_SOURCE);
}

/**
 * The proxy document a run's browser serves at one App's own origin. Its one
 * host is the run page, so it takes the App's document from nowhere else,
 * and only the bytes the harness admitted.
 */
export function renderRunPageProxyHtml(context: ViewContext): string {
  return withoutLocalFrameSources(proxyHtmlFor([context.hostOrigin])).replace('"__MCPJAM_VIEW_CONTEXT__"', () => JSON.stringify(context));
}

/** Test-only: drop the memo so a `vi.mock` of the config is observable. */
export function resetSandboxProxyHtmlForTests(): void {
  rendered = null;
}
