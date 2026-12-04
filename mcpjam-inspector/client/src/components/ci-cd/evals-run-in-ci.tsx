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
  SecretField,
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
  // The one-time plaintext value, dropped when the drawer closes.
  const [mintedKey, setMintedKey] = useState<string | null>(null);
  return (
    <RunInCiButton
      testId={testId}
      description="Run this suite on every pull request with GitHub Actions."
      agentPrompt={buildCiAgentPrompt(workflow, EVALS_API_KEY_SECRET)}
      onOpenChange={(open) => {
        if (!open) setMintedKey(null);
      }}
    >
      <CiStep number={1} title="Add your MCPJam API key to GitHub">
        <GitHubSecretLine />
        <SecretField label="Name">
          <SecretName name={EVALS_API_KEY_SECRET} />
        </SecretField>
        <SecretField label="Secret">
          {mintedKey ? (
            <>
              <CopyableCodeBlock
                code={mintedKey}
                copyLabel="Copy API key"
                preClassName="py-2.5"
                sensitive
              />
              <p className="text-xs text-muted-foreground">
                Shown only until you close this panel.
              </p>
            </>
          ) : (
            <CreateApiKeyStep
              onKeyCreated={setMintedKey}
              hasKey={false}
              projectId={projectId}
              signInReturnPath={captureCurrentReturnPath() ?? undefined}
              showKeyStatus={false}
            />
          )}
        </SecretField>
      </CiStep>
      <CiStep number={2} title="Add the workflow to your repository">
        <CiWorkflowFile workflow={workflow} />
      </CiStep>
    </RunInCiButton>
  );
}
