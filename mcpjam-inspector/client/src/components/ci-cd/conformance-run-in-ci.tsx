import { useMemo } from "react";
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
  protocolVersion?: string;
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
 * the same way: the CLI only sends an Authorization value as `Bearer`.
 */
function credentialHeader(
  headers: HeadersInit | undefined,
): ServerTokenHeader | null | undefined {
  if (!headers) return null;
  for (const [name, value] of new Headers(headers).entries()) {
    const header = TOKEN_HEADERS[name.toLowerCase()];
    if (header === "Authorization" && !/^bearer\s/i.test(value)) {
      return undefined;
    }
    if (header) return header;
  }
  return null;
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
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "::1" ||
    host === "0.0.0.0" ||
    /^127\./.test(host)
  ) {
    return null;
  }
  return url.toString();
}

/** What CI needs to repeat a saved run, or null when it cannot run there. */
export function conformanceCiTarget(
  server: ServerWithName | undefined,
  suiteKinds: readonly string[],
  protocolVersion?: string,
): ConformanceCiTarget | null {
  const config = server?.config;
  if (!config || !("url" in config) || !config.url) return null;
  const url = ciServerUrl(String(config.url));
  if (!url) return null;
  const suites = ciConformanceSuites(suiteKinds);
  if (suites.length === 0) return null;
  const tokenHeader =
    server.oauthTokens ||
    server.hasBearerToken ||
    ("hasBearerToken" in config && config.hasBearerToken === true) ||
    config.accessToken ||
    config.refreshToken
      ? "Authorization"
      : credentialHeader(config.requestInit?.headers);
  if (tokenHeader === undefined) return null;
  return { url, suites, protocolVersion, tokenHeader };
}
