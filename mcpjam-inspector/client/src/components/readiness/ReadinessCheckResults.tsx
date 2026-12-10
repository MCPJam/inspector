import { useState } from "react";
import {
  directoryFlowField,
  type DirectoryFlow,
  type PlacedFinding,
  type PlacedStep,
} from "@mcpjam/sdk/browser";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import { EvidenceDrawer } from "./EvidenceDrawer";
import { evidenceNote } from "./EvidenceStatus";
import { severityOf, SOURCE } from "./McpjamChecks";
import { PortalStepRail } from "./PortalStepRail";
import { AnswerOrigin, NO_PEOPLE } from "./AnswerOrigin";
import { PackageField } from "./OpenAiMetadata";
import { PortalField } from "./PortalField";
import { buildProjectPluginPath, useAppNavigate } from "@/lib/app-navigation";
import type { DirectorySubmissionSession } from "@/hooks/use-directory-submission";
import type { SubmissionScope } from "@/lib/apis/directory-submissions-api";

const OUTCOMES = [
  "Blocker",
  "Likely flag",
  "Not checked",
  "Note",
  "Passed",
  "Does not apply",
];

function outcome(entry: PlacedFinding): string {
  if (
    entry.evidenceStatus !== "established" &&
    entry.evidenceStatus !== "inconclusive"
  ) {
    return "Not checked";
  }
  return severityOf(entry).label ?? "Note";
}

export function ReadinessCheckResults({
  flow,
  scope,
  runId,
  steps,
  session,
}: {
  flow: DirectoryFlow;
  scope?: SubmissionScope;
  runId: string;
  steps?: PlacedStep[];
  session: DirectorySubmissionSession;
}) {
  const navigate = useAppNavigate();
  const [selectedStep, setSelectedStep] = useState<number>();
  const [evidence, setEvidence] = useState<{
    entry: PlacedFinding;
    runId: string;
  }>();
  const firstFinding =
    steps?.find((step) => step.counts.blockers > 0) ??
    steps?.find(
      (step) => step.fieldIssues.length > 0 || step.findings.length > 0,
    );
  const active =
    selectedStep ??
    Math.max(
      0,
      flow.steps.findIndex(({ id }) => id === firstFinding?.step),
    );
  const step = flow.steps[active];
  const result = steps?.find((entry) => entry.step === step.id);
  const labelFor = (key: string) => directoryFlowField(flow, key)?.label ?? key;
  const findings = [...(result?.findings ?? [])].sort(
    (a, b) => OUTCOMES.indexOf(outcome(a)) - OUTCOMES.indexOf(outcome(b)),
  );
  const collapsedOutcomes = ["Passed", "Does not apply", "Not checked"];
  const collapsed = findings.filter((entry) =>
    collapsedOutcomes.includes(outcome(entry)),
  );
  const outstanding = findings.filter((entry) => !collapsed.includes(entry));
  const listingFields = step.id === "listing" ? step.fields : [];
  const packageFields = listingFields.filter(
    (field) => field.managedBy === "package",
  );
  const savedPluginId = session.view?.pluginId;
  const editableFields = listingFields.filter(
    (field) => field.managedBy !== "package",
  );
  const fieldIssues =
    result?.fieldIssues.filter(
      (issue) => !editableFields.some(({ key }) => key === issue.key),
    ) ?? [];
  const row = (entry: PlacedFinding) => {
    const status = outcome(entry);
    const finding = entry.finding;
    const observation =
      evidenceNote(entry, labelFor) ?? SOURCE[finding.provenance];
    return (
      <li
        key={finding.id}
        className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-3"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium">{finding.title}</p>
            <Badge
              variant="outline"
              className={
                status === "Blocker"
                  ? "border-destructive/40 text-destructive"
                  : undefined
              }
            >
              {status}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {status !== "Not checked" && finding.remediation
              ? finding.remediation
              : observation}
          </p>
        </div>
        <Button
          size="sm"
          variant="link"
          className="h-auto p-0 underline"
          onClick={() => setEvidence({ entry, runId })}
        >
          Show evidence<span className="sr-only"> for {finding.title}</span>
        </Button>
      </li>
    );
  };

  return (
    <div className="grid items-start gap-5 md:grid-cols-[14rem_minmax(0,1fr)]">
      <PortalStepRail
        label="Directory portal steps"
        labeledCounts
        showCompletionMarks={false}
        active={active}
        marked={() => true}
        onSelect={(index) => {
          setSelectedStep(index);
          setEvidence(undefined);
        }}
        steps={flow.steps.map(({ id, title }) => {
          const counts = steps?.find(({ step }) => step === id)?.counts;
          return {
            id,
            title,
            toFix: (counts?.toFix ?? 0) + (counts?.blockers ?? 0),
            likelyFlags: counts?.likelyFlags ?? 0,
            notChecked: counts?.notChecked ?? 0,
          };
        })}
      />
      <section className="min-w-0 md:border-l md:border-border md:pl-6">
        <h2 className="text-lg font-semibold">{step.title}</h2>
        {editableFields.length > 0 && (
          <section
            className="my-4 max-w-2xl space-y-4"
            aria-label="Listing fields"
          >
            <p className="text-sm text-muted-foreground">
              Changes save automatically. Run checks again to refresh findings.
            </p>
            {session.saving && (
              <p role="status" className="text-sm text-muted-foreground">
                Saving listing…
              </p>
            )}
            {editableFields.map((field) => {
              const issue = session.issues.find(({ key }) => key === field.key);
              return (
                <PortalField
                  key={field.key}
                  field={field}
                  value={session.values[field.key]}
                  issue={issue}
                  mark={
                    <AnswerOrigin
                      field={field}
                      answer={session.answers.find(
                        ({ key }) => key === field.key,
                      )}
                      issue={issue}
                      people={NO_PEOPLE}
                      onConfirm={() => session.confirm(field.key)}
                    />
                  }
                  onChange={(value) => session.setAnswer(field.key, value)}
                />
              );
            })}
          </section>
        )}
        {packageFields.length > 0 && (
          <section
            className="my-4 space-y-4 rounded-lg border p-4"
            aria-label="Package metadata"
          >
            <p className="text-sm text-muted-foreground">
              These fields come from the saved package. Edit the package source
              and select the new version to check your changes.
            </p>
            {savedPluginId && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => navigate(buildProjectPluginPath(savedPluginId))}
              >
                View saved package
              </Button>
            )}
            <dl className="space-y-3">
              {packageFields.map((field) => (
                <PackageField
                  key={field.key}
                  field={field}
                  value={session.values[field.key]}
                  findings={[]}
                />
              ))}
            </dl>
          </section>
        )}
        {outstanding.length > 0 && (
          <ul className="divide-y divide-border">{outstanding.map(row)}</ul>
        )}
        {fieldIssues.length > 0 && (
          <section className="mt-3 rounded-md border border-border p-3">
            <h3 className="text-sm font-medium">Fields to fill</h3>
            <ul className="mt-2 space-y-2 text-sm">
              {fieldIssues.map((issue) => (
                <li key={`${issue.key}:${issue.code}`}>
                  <span className="font-medium">{labelFor(issue.key)}</span>
                  <p className="text-muted-foreground">{issue.message}</p>
                </li>
              ))}
            </ul>
            <a
              className="mt-2 inline-block text-sm underline"
              href={flow.source.url}
              target="_blank"
              rel="noreferrer"
            >
              View official requirements
            </a>
          </section>
        )}
        {collapsed.length > 0 && (
          <details className="mt-3 rounded-md border border-border px-3 py-2">
            <summary className="cursor-pointer text-sm font-medium">
              {collapsedOutcomes
                .flatMap((status) => {
                  const count = collapsed.filter(
                    (entry) => outcome(entry) === status,
                  ).length;
                  return count
                    ? [
                        `${count} ${status === "Does not apply" ? "do not apply" : status.toLowerCase()}`,
                      ]
                    : [];
                })
                .join(" · ")}
            </summary>
            <ul className="divide-y divide-border">{collapsed.map(row)}</ul>
          </details>
        )}
        {!listingFields.length &&
          !result?.findings.length &&
          !fieldIssues.length && (
            <p className="mt-2 text-sm text-muted-foreground">
              No results for this portal step.
            </p>
          )}
      </section>
      {evidence?.runId === runId && scope && (
        <EvidenceDrawer
          flow={flow}
          scope={scope}
          resultsRunId={runId}
          entry={evidence.entry}
          onClose={() => setEvidence(undefined)}
        />
      )}
    </div>
  );
}
