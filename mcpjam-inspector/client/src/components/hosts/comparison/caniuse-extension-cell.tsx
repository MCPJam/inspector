import { ArrowUpRight, Info } from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import type {
  HostComparisonSubject,
  HostConfigFieldDef,
} from "@/lib/host-config-field-schema";
import { getCaniuseSupportLabel } from "./caniuse-capability-catalog";
import { fieldExtensionEvidence } from "./caniuse-extension-probes";
import {
  orderPublicClients,
  type CapabilityCoverage,
} from "./caniuse-coverage";
import { getSupportLevel } from "./support-level";
import { SupportChip } from "./support-chip";

/**
 * One client's result for one MCP extension: the level chip, then the client
 * version and date when available. A run may have no extension verdict.
 */
export function ExtensionProbeCell({
  field,
  subject,
}: {
  field: HostConfigFieldDef;
  subject: HostComparisonSubject;
}) {
  const level = getSupportLevel(field, subject.config) ?? "untested";
  const evidence = fieldExtensionEvidence(field, subject.config);
  const label =
    evidence?.level === "untested"
      ? "No verdict"
      : getCaniuseSupportLabel(level, field.id);
  if (!evidence) return <SupportChip level={level} label={label} />;

  const measured = [
    evidence.clientVersion ? `v${evidence.clientVersion}` : "Version unknown",
    evidence.testedOn,
  ].join(" · ");
  return (
    <span className="inline-flex flex-col items-center gap-1">
      <span className="inline-flex items-center gap-1.5">
        <SupportChip level={level} label={label} />
        {evidence.notes.length > 0 && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={`How ${subject.hostName} differs from the spec`}
                className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground/70 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                <Info className="size-3" />
              </button>
            </TooltipTrigger>
            <TooltipContent
              side="top"
              variant="muted"
              className="max-w-[min(360px,calc(100vw-24px))] text-left [text-wrap:normal]"
            >
              <ul className="space-y-1">
                {evidence.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </TooltipContent>
          </Tooltip>
        )}
      </span>
      <span className="text-[11px] leading-tight text-muted-foreground tabular-nums">
        {evidence.runUrl ? (
          <a
            href={evidence.runUrl}
            target="_blank"
            rel="noreferrer"
            aria-label={`Probe run for ${subject.hostName}: ${measured}`}
            className="inline-flex items-center gap-0.5 rounded-sm underline decoration-muted-foreground/40 underline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            {measured}
            <ArrowUpRight aria-hidden className="size-3" />
          </a>
        ) : (
          measured
        )}
      </span>
    </span>
  );
}

export function ExtensionProbeRunList({
  coverage,
  fieldId,
}: {
  coverage: CapabilityCoverage;
  fieldId: string;
}) {
  const evidenceByHost = new Map(
    coverage.rows.flatMap(({ subject, evidence }) =>
      evidence ? [[subject.hostId, evidence] as const] : [],
    ),
  );
  const runs = orderPublicClients(
    coverage.rows
      .map(({ subject }) => subject)
      .filter(({ hostId }) => evidenceByHost.has(hostId)),
  ).flatMap((subject) => {
    const evidence = evidenceByHost.get(subject.hostId);
    return evidence ? [{ subject, evidence }] : [];
  });
  if (runs.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No probe runs yet.
      </p>
    );
  }
  return (
    <ul className="divide-y divide-border rounded-lg border border-border bg-card text-card-foreground">
      {runs.map(({ subject, evidence }) => (
          <li
            key={subject.hostId}
            className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[10rem_auto_minmax(0,1fr)_auto] sm:items-center sm:gap-4"
          >
            <span className="font-medium">{subject.hostName}</span>
            <SupportChip
              level={evidence.level}
              label={
                evidence.level === "untested"
                  ? "No verdict"
                  : getCaniuseSupportLabel(evidence.level, fieldId)
              }
              className="w-fit"
            />
            <span className="text-muted-foreground">
              {[
                evidence.clientVersion
                  ? `Version ${evidence.clientVersion}`
                  : "Version unknown",
                evidence.dateLabel,
                ...evidence.notes,
              ].join(" · ")}
            </span>
            {evidence.runUrl ? (
              <a
                href={evidence.runUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-medium underline decoration-primary/70 underline-offset-4"
              >
                Probe run <ArrowUpRight aria-hidden className="size-3" />
              </a>
            ) : null}
          </li>
      ))}
    </ul>
  );
}
