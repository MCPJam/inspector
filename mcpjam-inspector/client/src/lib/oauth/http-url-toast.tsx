import {
  authorizationServerEndpoints,
  type OAuthFlowStep,
} from "@mcpjam/sdk/browser";
import { toast } from "@/lib/toast";

const warnings = {
  server: {
    title: "OAuth traffic on this server uses HTTP.",
    description: "Use HTTPS to keep tokens private.",
    spec: "https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1-13#section-1.5",
  },
  resource: {
    title: "The resource URL uses HTTP.",
    description: (
      <>
        The MCP server’s <code>resource</code> field must use HTTPS.
      </>
    ),
    spec: "https://www.rfc-editor.org/rfc/rfc9728.html#section-1.2",
  },
  issuer: {
    title: "The issuer URL uses HTTP.",
    description: (
      <>
        The authorization server’s <code>issuer</code> field must use HTTPS.
      </>
    ),
    spec: "https://www.rfc-editor.org/rfc/rfc8414.html#section-2",
  },
};

export type HttpWarning = keyof typeof warnings;

function isHttp(url: unknown): boolean {
  return (
    typeof url === "string" &&
    URL.canParse(url) &&
    new URL(url).protocol === "http:"
  );
}

export type OAuthResponseObserver = (
  url: string,
  finalUrl: string | undefined,
  status: number,
  body: unknown,
) => void;

interface DiscoveryUrls {
  serverUrl?: string;
  finalUrl?: string;
  resourceMetadataUrl?: string;
  authorizationServerUrl?: string;
  resourceMetadata?: { resource?: unknown };
  authorizationServerMetadata?: Record<string, unknown>;
}

// Malformed and non-web URLs can fail conformance without being HTTP URLs.
export function httpWarningsForFlow(state: DiscoveryUrls): HttpWarning[] {
  const result: HttpWarning[] = [];
  const metadata = state.authorizationServerMetadata;
  if (
    isHttp(state.serverUrl) ||
    isHttp(state.finalUrl) ||
    isHttp(state.resourceMetadataUrl) ||
    isHttp(state.authorizationServerUrl) ||
    (metadata &&
      authorizationServerEndpoints(metadata).some(({ url }) => isHttp(url)))
  ) {
    result.push("server");
  }
  if (isHttp(state.resourceMetadata?.resource)) result.push("resource");
  if (isHttp(metadata?.issuer)) result.push("issuer");
  return result;
}

// Inspect the actual response before validation can discard a rejected field.
// This also catches HTTP redirects and avoids reporting a synthetic legacy issuer.
export function httpWarningsForResponse(
  step: OAuthFlowStep,
  url: string,
  finalUrl: string | undefined,
  status: number,
  body: unknown,
): HttpWarning[] {
  const sources: DiscoveryUrls = { serverUrl: url, finalUrl };
  if (
    status >= 200 &&
    status < 300 &&
    body &&
    typeof body === "object" &&
    !Array.isArray(body)
  ) {
    if (step === "request_resource_metadata" && "resource" in body) {
      sources.resourceMetadata = { resource: body.resource };
    }
    if (step === "request_authorization_server_metadata") {
      sources.authorizationServerMetadata = body as Record<string, unknown>;
    }
  }
  return httpWarningsForFlow(sources);
}

// Sonner collapses simultaneous toasts. Give each link its own time on screen.
const pending = new Set<HttpWarning>();
const shown = new Set<HttpWarning>();

function showNext() {
  const [kind] = pending;
  if (!kind) return;
  const { title, description, spec } = warnings[kind];
  const advance = () => {
    if (pending.delete(kind)) showNext();
  };
  toast.warning(title, {
    id: `oauth-http-${kind}`,
    description: (
      <>
        {description}{" "}
        <a
          href={spec}
          target="_blank"
          rel="noopener noreferrer"
          className="whitespace-nowrap underline underline-offset-2"
        >
          Read the spec
        </a>
      </>
    ),
    onDismiss: advance,
    onAutoClose: advance,
  });
  try {
    sessionStorage.setItem(`mcpjam:oauth-http-${kind}`, "1");
  } catch {
    shown.add(kind);
  }
}

function alreadyShown(kind: HttpWarning): boolean {
  try {
    return (
      shown.has(kind) ||
      sessionStorage.getItem(`mcpjam:oauth-http-${kind}`) === "1"
    );
  } catch {
    return shown.has(kind);
  }
}

export function showHttpWarnings(kinds: readonly HttpWarning[]) {
  const idle = pending.size === 0;
  for (const kind of kinds) {
    if (Object.hasOwn(warnings, kind) && !alreadyShown(kind)) pending.add(kind);
  }
  if (idle) showNext();
}
