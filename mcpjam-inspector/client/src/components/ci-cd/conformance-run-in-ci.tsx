import { useMemo } from "react";
import {
  MCP_PROTOCOL_VERSIONS,
  type McpProtocolVersion,
} from "@mcpjam/sdk/browser";
import type { ServerWithName } from "@/hooks/use-app-state";
import {
  buildCiAgentPrompt,
  buildConformanceWorkflow,
  ciConformanceSuites,
  SERVER_TOKEN_SECRET,
  type ServerTokenHeader,
} from "@/lib/ci-cd/ci-workflows";
import { CiStep, CiWorkflowFile, RunInCiButton } from "./run-in-ci-sheet";

export type ConformanceCiTarget = {
  url: string;
  suites: string[];
  protocolVersion?: McpProtocolVersion;
  /** The header carrying the server's credential, which CI reads from a GitHub secret. */
  tokenHeader: ServerTokenHeader | null;
};

export function ConformanceRunInCi({
  target,
}: {
  target: ConformanceCiTarget;
}) {
  const workflow = useMemo(() => buildConformanceWorkflow(target), [target]);
  return (
    <RunInCiButton
      testId="conformance-run-in-ci"
      description="Check this server on every pull request with GitHub Actions."
      agentPrompt={buildCiAgentPrompt(
        workflow,
        target.tokenHeader ? SERVER_TOKEN_SECRET : null,
      )}
    >
      <CiStep title="Add the workflow to your repository">
        <CiWorkflowFile workflow={workflow} />
      </CiStep>
    </RunInCiButton>
  );
}

const TOKEN_HEADERS: Record<string, ServerTokenHeader> = {
  authorization: "Authorization",
  "x-api-key": "X-API-Key",
  cookie: "Cookie",
};

/**
 * The header carrying the saved credential. `undefined` when CI cannot send it
 * the same way: the CLI only sends an Authorization value as `Bearer`, and a
 * header it doesn't know may be a credential the workflow would leave out.
 */
function credentialHeader(
  headers: HeadersInit | undefined,
): ServerTokenHeader | null | undefined {
  if (!headers) return null;
  let found: ServerTokenHeader | null = null;
  for (const [name, value] of new Headers(headers).entries()) {
    const header = TOKEN_HEADERS[name.toLowerCase()];
    if (!header || found) return undefined;
    if (header === "Authorization" && !/^bearer\s/i.test(value)) {
      return undefined;
    }
    found = header;
  }
  return found;
}

/** Hosts a GitHub-hosted runner can't reach: loopback, link-local, private. */
function isUnreachableHost(host: string): boolean {
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "::1" ||
    host === "0.0.0.0"
  ) {
    return true;
  }
  const ipv4 = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    return (
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  return /^(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/i.test(host);
}

/**
 * A URL the workflow file can carry: public, with no credential in it, and
 * nothing GitHub would evaluate as an expression.
 */
function ciServerUrl(raw: string): string | null {
  if (raw.includes("${{")) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.search) return null;
  if (isUnreachableHost(url.hostname.replace(/^\[|\]$/g, ""))) return null;
  return url.toString();
}

/** What CI needs to repeat a saved run, or null when it cannot run there. */
export function conformanceCiTarget(
  server: ServerWithName | undefined,
  suiteKinds: readonly string[],
  protocolVersion?: string,
  hasSavedHostedOAuthLogin?: boolean,
): ConformanceCiTarget | null {
  const config = server?.config;
  if (!config || !("url" in config) || !config.url) return null;
  const url = ciServerUrl(String(config.url));
  if (!url) return null;
  const suites = ciConformanceSuites(suiteKinds);
  if (suites.length === 0) return null;
  // An OAuth or XAA token expires and CI can't refresh it or sign in again.
  // Hosted Auto servers need to be known anonymous before CI can run them.
  if (
    server.authMethod === "oauth" ||
    (server.authMethod === "auto" && hasSavedHostedOAuthLogin !== false) ||
    (server.useOAuth && !server.authMethod) ||
    server.authMethod === "xaa" ||
    server.useXaa ||
    server.oauthTokens ||
    config.refreshToken
  ) {
    return null;
  }
  const headers = config.requestInit?.headers;
  const hasBearer =
    server.hasBearerToken ||
    ("hasBearerToken" in config && config.hasBearerToken === true) ||
    Boolean(config.accessToken);
  // Saved headers whose names the browser never received.
  if (server.hasHeaders && !headers && !hasBearer) return null;
  const tokenHeader = hasBearer ? "Authorization" : credentialHeader(headers);
  if (tokenHeader === undefined) return null;
  return {
    url,
    suites,
    protocolVersion: MCP_PROTOCOL_VERSIONS.find(
      (version) => version === protocolVersion,
    ),
    tokenHeader,
  };
}
