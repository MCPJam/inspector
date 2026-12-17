import { useMemo, useState } from "react";
import { AlertCircle } from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@mcpjam/design-system/alert";
import {
  buildCiAgentPrompt,
  buildEvalsWorkflow,
  EVALS_API_KEY_SECRET,
} from "@/lib/ci-cd/ci-workflows";
import { CopyableCodeBlock } from "@/components/evals/copyable-code-block";
import { CreateApiKeyStep } from "@/components/evals/sdk-eval-quickstart";
import { captureCurrentReturnPath } from "@/lib/app-navigation";
import { resolveDeploymentOrigin } from "@/lib/deployment-origin";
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
  const deployment = resolveDeploymentOrigin();
  const apiUrl =
    deployment.kind === "self-hosted-https" ? deployment.apiUrl : undefined;
  const workflow = useMemo(
    () => buildEvalsWorkflow({ projectId, suiteId, apiUrl }),
    [projectId, suiteId, apiUrl],
  );
  // The one-time plaintext value, dropped when the drawer closes.
  const [mintedKey, setMintedKey] = useState<string | null>(null);

  if (deployment.kind === "self-hosted-http") {
    return (
      <RunInCiButton
        testId={testId}
        description="Run this suite on every pull request with GitHub Actions."
      >
        <Alert
          className="border-border/70 bg-muted/40"
          data-testid="evals-run-in-ci-https-required"
        >
          <AlertCircle className="size-4" aria-hidden />
          <AlertTitle>CI/CD needs an HTTPS address</AlertTitle>
          <AlertDescription>
            <p>
              The MCPJam GitHub Action only connects over HTTPS. This install is
              currently served at{" "}
              <code className="font-mono text-xs">{deployment.origin}</code>, so
              a generated workflow cannot reach it safely.
            </p>
            <p>
              Serve MCPJam over HTTPS, or set{" "}
              <code className="font-mono text-xs">MCPJAM_PUBLIC_ORIGIN</code> to
              its HTTPS address, then restart MCPJam and reload this page.
            </p>
          </AlertDescription>
        </Alert>
      </RunInCiButton>
    );
  }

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
