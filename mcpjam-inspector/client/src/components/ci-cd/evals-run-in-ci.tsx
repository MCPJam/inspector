import { useMemo, useState } from "react";
import {
  buildCiAgentPrompt,
  buildEvalsWorkflow,
  EVALS_API_KEY_SECRET,
} from "@/lib/ci-cd/ci-workflows";
import { CopyableCodeBlock } from "@/components/evals/copyable-code-block";
import { CreateApiKeyStep } from "@/components/evals/sdk-eval-quickstart";
import { captureCurrentReturnPath } from "@/lib/app-navigation";
import {
  CiStep,
  CiWorkflowFile,
  GitHubSecretLine,
  RunInCiButton,
  SecretName,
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
  // The one-time plaintext value, kept only in this mount.
  const [mintedKey, setMintedKey] = useState<string | null>(null);
  return (
    <RunInCiButton
      testId={testId}
      description="Run this suite on every pull request with GitHub Actions."
      agentPrompt={buildCiAgentPrompt(workflow, EVALS_API_KEY_SECRET)}
    >
      <CiStep number={1} title="Add your MCPJam API key to GitHub">
        <CreateApiKeyStep
          onKeyCreated={setMintedKey}
          hasKey={mintedKey !== null}
          projectId={projectId}
          signInReturnPath={captureCurrentReturnPath() ?? undefined}
        />
        {mintedKey ? (
          <>
            <CopyableCodeBlock
              code={mintedKey}
              copyLabel="Copy API key"
              preClassName="py-2.5"
              sensitive
            />
            <p className="text-sm text-muted-foreground">
              This key won't be shown again. Copy it now.
            </p>
          </>
        ) : null}
        <GitHubSecretLine />
        <SecretName name={EVALS_API_KEY_SECRET} />
      </CiStep>
      <CiStep number={2} title="Add the workflow to your repository">
        <CiWorkflowFile workflow={workflow} />
      </CiStep>
    </RunInCiButton>
  );
}
