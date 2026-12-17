/**
 * The "Run in CI/CD" drawer shared by Evals and Conformance: one button beside
 * Run, and one drawer that hands over the GitHub Actions workflow for what the
 * page just ran. Every copy action is the Copy button inside its container.
 */

import { useState, type ReactNode } from "react";
import { Bot, Download, Workflow } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@mcpjam/design-system/sheet";
import { CopyableCodeBlock } from "@/components/evals/copyable-code-block";
import { downloadTextFile } from "@/lib/download-text-file";
import { copyToClipboard } from "@/lib/clipboard";
import { toast } from "@/lib/toast";
import { CI_DOCS_URL, type CiWorkflow } from "@/lib/ci-cd/ci-workflows";

export function RunInCiButton({
  children,
  description,
  agentPrompt,
  testId,
  onOpenChange,
}: {
  children: ReactNode;
  description: string;
  onOpenChange?: (open: boolean) => void;
  /** Copied by the footer action for readers who hand setup to a coding agent. */
  agentPrompt?: string | null;
  testId: string;
}) {
  const copyAgentPrompt = async () => {
    if (!agentPrompt) return;
    if (await copyToClipboard(agentPrompt)) {
      toast.success("Copied prompt for your agent");
    } else {
      toast.error("Could not copy the prompt. Copy the workflow instead.");
    }
  };
  const [open, setOpenState] = useState(false);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange?.(next);
  };
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
        data-testid={testId}
      >
        <Workflow className="size-3.5" aria-hidden />
        Run in CI/CD
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="right"
          className="w-full gap-0 overflow-y-auto outline-none sm:max-w-xl"
          data-testid={`${testId}-drawer`}
        >
          <SheetHeader className="border-b px-6 py-4">
            <SheetTitle className="text-lg">Run in CI/CD</SheetTitle>
            <SheetDescription>{description}</SheetDescription>
          </SheetHeader>
          <div className="flex flex-col gap-6 px-6 py-5">{children}</div>
          {agentPrompt ? (
            <div className="mt-auto border-t px-6 py-4">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={copyAgentPrompt}
              >
                <Bot className="size-3.5" aria-hidden />
                Copy prompt for your agent
              </Button>
            </div>
          ) : null}
        </SheetContent>
      </Sheet>
    </>
  );
}

/** A numbered step. Leave `number` out when the drawer has only one step. */
export function CiStep({
  number,
  title,
  children,
}: {
  number?: number;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="flex gap-3">
      {number !== undefined ? (
        <span
          aria-hidden
          className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground"
        >
          {number}
        </span>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        {children}
      </div>
    </section>
  );
}

/** Where the secret goes in GitHub, with the CI/CD guide one click away. */
export function GitHubSecretLine() {
  return (
    <p className="text-sm text-muted-foreground">
      Add it as a repository secret in GitHub Actions.{" "}
      <a
        href={CI_DOCS_URL}
        target="_blank"
        rel="noreferrer"
        className="text-primary underline-offset-4 hover:underline"
      >
        Learn more
      </a>
    </p>
  );
}

/** A labeled field of GitHub's new-secret form: Name or Secret. */
export function SecretField({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

/** The exact secret name, which the workflow reads, with Copy inside. */
export function SecretName({ name }: { name: string }) {
  return (
    <CopyableCodeBlock
      code={name}
      copyLabel={`Copy ${name}`}
      preClassName="py-2.5"
    />
  );
}

export function CiWorkflowFile({ workflow }: { workflow: CiWorkflow }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <code className="truncate font-mono text-xs text-muted-foreground">
          {workflow.path}
        </code>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() =>
            downloadTextFile(
              workflow.fileName,
              workflow.yaml,
              "text/yaml;charset=utf-8",
            )
          }
        >
          <Download className="size-3.5" aria-hidden />
          Download
        </Button>
      </div>
      <CopyableCodeBlock code={workflow.yaml} copyLabel="Copy workflow" />
      <p className="text-sm text-muted-foreground">
        Commit it and open a pull request. The result shows in the pull
        request's checks.
      </p>
    </div>
  );
}
