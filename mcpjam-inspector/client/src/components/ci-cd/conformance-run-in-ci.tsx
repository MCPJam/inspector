import { useMemo } from "react";
import type { ServerWithName } from "@/hooks/use-app-state";
import {
  buildConformanceWorkflow,
  ciConformanceSuites,
  SERVER_TOKEN_SECRET,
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
  /** The server needs a bearer token, which CI reads from a GitHub secret. */
  needsToken: boolean;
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
      {target.needsToken ? (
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

const AUTH_HEADERS = ["authorization", "x-api-key", "cookie"];

function hasCredentialHeader(headers: HeadersInit | undefined): boolean {
  if (!headers) return false;
  return [...new Headers(headers).keys()].some((name) =>
    AUTH_HEADERS.includes(name.toLowerCase()),
  );
}

/** What CI needs to repeat a saved run, or null when it cannot run there. */
export function conformanceCiTarget(
  server: ServerWithName | undefined,
  suiteKinds: readonly string[],
  protocolVersion?: string,
): ConformanceCiTarget | null {
  const config = server?.config;
  if (!config || !("url" in config) || !config.url) return null;
  const suites = ciConformanceSuites(suiteKinds);
  if (suites.length === 0) return null;
  const needsToken =
    Boolean(server.oauthTokens) ||
    Boolean(config.accessToken) ||
    Boolean(config.refreshToken) ||
    hasCredentialHeader(config.requestInit?.headers);
  return { url: String(config.url), suites, protocolVersion, needsToken };
}
