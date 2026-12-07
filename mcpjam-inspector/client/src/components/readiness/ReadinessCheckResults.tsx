import { useState, type ReactNode } from "react";
import {
  directoryFlowField,
  type DirectoryFlow,
  type PlacedFinding,
  type PlacedStep,
} from "@mcpjam/sdk/browser";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import { citationOf, EvidenceDrawer } from "./EvidenceDrawer";
import { evidenceNote, EvidenceStatusBadge } from "./EvidenceStatus";
import { severityOf, SOURCE } from "./McpjamChecks";
import { PortalStepRail } from "./PortalStepRail";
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
  beforeResults,
}: {
  flow: DirectoryFlow;
  scope?: SubmissionScope;
  runId?: string;
  steps?: PlacedStep[];
  beforeResults: ReactNode;
}) {
  const [selectedStep, setSelectedStep] = useState<number>();
  const [evidence, setEvidence] = useState<PlacedFinding>();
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
  const passes = findings.filter((entry) =>
    ["Passed", "Does not apply"].includes(outcome(entry)),
  );
  const outstanding = findings.filter((entry) => !passes.includes(entry));
  const row = (entry: PlacedFinding) => {
    const status = outcome(entry);
    const finding = entry.finding;
    const rule = citationOf(finding.source);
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
            {status !== "Not checked" && (
              <EvidenceStatusBadge status={entry.evidenceStatus} />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <p>{observation}</p>
            <Button
              size="sm"
              variant="link"
              className="h-auto p-0 underline"
              onClick={() => setEvidence(entry)}
            >
              Show evidence<span className="sr-only"> for {finding.title}</span>
            </Button>
          </div>
          {rule && (
            <a
              className="inline-block text-xs text-muted-foreground underline underline-offset-2"
              href={rule.url}
              target="_blank"
              rel="noreferrer"
            >
              {rule.label}
            </a>
          )}
          {status !== "Not checked" && finding.remediation && (
            <p className="text-sm">{finding.remediation}</p>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className="grid items-start gap-5 md:grid-cols-[14rem_minmax(0,1fr)]">
      <PortalStepRail
        label="Directory portal steps"
        showCompletionMarks={false}
        preview={!runId}
        active={runId ? active : -1}
        marked={() => Boolean(runId)}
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
      {runId ? (
        <section className="min-w-0 md:border-l md:border-border md:pl-6">
          <h2 className="text-base font-semibold">{step.title}</h2>
          {outstanding.length > 0 && (
            <ul className="divide-y divide-border">{outstanding.map(row)}</ul>
          )}
          {result && result.fieldIssues.length > 0 && (
            <section className="mt-3 rounded-md border border-border p-3">
              <h3 className="text-sm font-medium">Fields to fill</h3>
              <ul className="mt-2 space-y-2 text-sm">
                {result.fieldIssues.map((issue) => (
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
          {passes.length > 0 && (
            <details className="mt-3 rounded-md border border-border px-3 py-2">
              <summary className="cursor-pointer text-sm font-medium">
                {passes.filter((entry) => outcome(entry) === "Passed").length}{" "}
                passed
                {passes.some((entry) => outcome(entry) === "Does not apply") &&
                  ` · ${passes.filter((entry) => outcome(entry) === "Does not apply").length} do not apply`}
              </summary>
              <ul className="divide-y divide-border">{passes.map(row)}</ul>
            </details>
          )}
          {!result?.findings.length && !result?.fieldIssues.length && (
            <p className="mt-2 text-sm text-muted-foreground">
              No results for this portal step.
            </p>
          )}
        </section>
      ) : (
        beforeResults
      )}
      {evidence && scope && runId && (
        <EvidenceDrawer
          flow={flow}
          scope={scope}
          resultsRunId={runId}
          entry={evidence}
          onClose={() => setEvidence(undefined)}
        />
      )}
    </div>
  );
}
