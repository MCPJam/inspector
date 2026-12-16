import { useState } from "react";
import { ArrowUpRight, Flag, Info } from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import {
  hostConfigField,
  type HostComparisonSubject,
  type HostConfigFieldDef,
} from "@/lib/host-config-field-schema";
import { getCaniuseSupportLabel } from "./caniuse-capability-catalog";
import {
  extensionFieldId,
  fieldExtensionEvidence,
  readExtensionProbe,
  usesCopilotTasksDeclaration,
} from "./caniuse-extension-probes";
import { readEventsHostSetting } from "@mcpjam/sdk/browser";
import { getSupportLevel } from "./support-level";
import { SupportChip } from "./support-chip";
import { useTouchTooltip } from "./use-touch-tooltip";

function extensionDetail(fieldId: string, { config }: HostComparisonSubject) {
  if (fieldId === extensionFieldId("tasks") && usesCopilotTasksDeclaration(config)) {
    return "Advertised by client";
  }
  if (fieldId === extensionFieldId("skills")) {
    const advertised = readExtensionProbe(config, "skills")?.advertised;
    if (advertised != null) {
      return advertised ? "Advertised" : "Not advertised";
    }
    return hostConfigField("capabilities.skillsExtension").read(config)
      ? "Advertised in profile"
      : null;
  }
  if (fieldId === extensionFieldId("events")) {
    const setting = readEventsHostSetting(config);
    if (setting.kind !== "valid") return null;
    return setting.modes.length
      ? `Configured for ${setting.modes.join(", ")} delivery`
      : "No delivery configured";
  }
  return null;
}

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
  const [open, setOpen] = useState(false);
  const touchTrigger = useTouchTooltip();
  const level = getSupportLevel(field, subject.config) ?? "untested";
  const evidence = fieldExtensionEvidence(field, subject.config);
  const label =
    level === "untested" && evidence?.level === "untested"
      ? "No verdict"
      : getCaniuseSupportLabel(level, field.id);
  const detail = extensionDetail(field.id, subject);
  if (!evidence && !detail) return <SupportChip level={level} label={label} />;

  const measured = evidence
    ? [
        evidence.clientVersion ? `v${evidence.clientVersion}` : "Version unknown",
        evidence.testedOn,
      ].join(" · ")
    : null;
  return (
    <span className="inline-flex flex-col items-center gap-1">
      <span className="inline-flex items-center gap-1.5">
        <SupportChip level={level} label={label} />
        {evidence && evidence.notes.length > 0 && (
          <Tooltip open={open} onOpenChange={setOpen}>
            <TooltipTrigger asChild>
              <button
                type="button"
                {...touchTrigger(open, setOpen)}
                aria-label={
                  evidence.behindFlag
                    ? `${subject.hostName} supports this behind a flag`
                    : `How ${subject.hostName} differs from the spec`
                }
                className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground/70 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                {evidence.behindFlag ? (
                  <Flag className="size-3" />
                ) : (
                  <Info className="size-3" />
                )}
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
        {evidence?.runUrl ? (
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
        {detail && <span className="block">{detail}</span>}
      </span>
    </span>
  );
}
