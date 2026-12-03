import { useMemo } from "react";
import {
  buildEvalsWorkflow,
  EVALS_API_KEY_SECRET,
} from "@/lib/ci-cd/ci-workflows";
import {
  CiStep,
  CiWorkflowFile,
  RunInCiButton,
  SecretName,
  SecretsLink,
} from "./run-in-ci-sheet";

/** Runs this eval suite on every pull request through the hosted evals action. */
export function EvalsRunInCi({
  projectId,
  suiteId,
  testId = "evals-run-in-ci",
}: {
  projectId: string;
  suiteId: string;
  testId?: string;
}) {
  const workflow = useMemo(
    () => buildEvalsWorkflow({ projectId, suiteId }),
    [projectId, suiteId],
  );
  return (
    <RunInCiButton
      testId={testId}
      description="Run this suite on every pull request with GitHub Actions."
    >
      <CiStep number={1} title="Add your MCPJam API key to GitHub">
        <p className="text-sm text-muted-foreground">
          Create a key in{" "}
          <a
            href="/settings/api-keys"
            target="_blank"
            rel="noreferrer"
            className="text-primary underline-offset-4 hover:underline"
          >
            API keys
          </a>
          , then save it as a <SecretsLink /> with this name:
        </p>
        <SecretName name={EVALS_API_KEY_SECRET} />
      </CiStep>
      <CiStep number={2} title="Add the workflow to your repository">
        <CiWorkflowFile workflow={workflow} />
      </CiStep>
    </RunInCiButton>
  );
}
