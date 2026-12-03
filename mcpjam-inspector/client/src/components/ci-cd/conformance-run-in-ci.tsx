import { useMemo } from "react";
import type { ServerWithName } from "@/hooks/use-app-state";
import {
  buildConformanceWorkflow,
  ciConformanceSuites,
  SERVER_TOKEN_SECRET,
  type ServerTokenHeader,
} from "@/lib/ci-cd/ci-workflows";
import {
  CiStep,
  CiWorkflowFile,
  RunInCiButton,
  SecretName,
  SecretsLink,
} from "./run-in-ci-sheet";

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
  const workflowStep = <CiWorkflowFile workflow={workflow} />;
  return (
    <RunInCiButton
      testId="conformance-run-in-ci"
      description="Check this server on every pull request with GitHub Actions."
    >
      {target.tokenHeader ? (
        <>
          <CiStep number={1} title="Add your server token to GitHub">
            <p className="text-sm text-muted-foreground">
              Save the token as a <SecretsLink /> with this name:
            </p>
            <SecretName name={SERVER_TOKEN_SECRET} />
          </CiStep>
          <CiStep number={2} title="Add the workflow to your repository">
            {workflowStep}
          </CiStep>
        </>
      ) : (
        <CiStep title="Add the workflow to your repository">
          {workflowStep}
        </CiStep>
      )}
    </RunInCiButton>
  );
}

const TOKEN_HEADERS: Record<string, ServerTokenHeader> = {
  authorization: "Authorization",
  "x-api-key": "X-API-Key",
  cookie: "Cookie",
};

function credentialHeader(
  headers: HeadersInit | undefined,
): ServerTokenHeader | null {
  if (!headers) return null;
  for (const name of new Headers(headers).keys()) {
    const header = TOKEN_HEADERS[name.toLowerCase()];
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
    server.oauthTokens || config.accessToken || config.refreshToken
      ? "Authorization"
      : credentialHeader(config.requestInit?.headers);
  return { url, suites, protocolVersion, tokenHeader };
}
