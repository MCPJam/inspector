import type { ErrorOrigin, NormalizedError } from "@mcpjam/sdk/browser";
import { ErrorCard } from "@/components/ui/error-card";
import { useOrgModelsHandoff } from "@/hooks/use-org-models-handoff";
import { MANAGE_AI_PROVIDERS } from "@/lib/org-keys-refusal";
import { cn } from "@/lib/utils";
import { useOptionalSharedAppState } from "@/state/app-state-context";
import { findProjectByAnyId } from "@/state/app-types";
import type {
  RunErrorBreakdown,
  RunErrorCause,
} from "./run-error-breakdown-model";

const NEXT_STEPS: Record<RunErrorCause, string> = {
  notStarted: "Fix the setup problem and run the suite again.",
  serverUnreachable:
    "Check that your MCP server is running and reachable, then run the suite again.",
  serverError:
    "Inspect the failing trace and your MCP server logs, then run the suite again.",
  testInput:
    "Update the tool inputs saved in the failing test case, then run the suite again.",
  settings: "Check your suite and workspace settings, then run the suite again.",
  orgProviders: "Run the suite again after an AI provider is connected.",
  platform:
    "Run the suite again. If the error repeats, check your AI model provider status or contact support.",
  unknown:
    "Open a failing result below to inspect what failed, then run the suite again.",
};

const CAUSE_ORIGIN: Record<RunErrorCause, ErrorOrigin> = {
  notStarted: "user_config",
  serverUnreachable: "user_server",
  serverError: "user_server",
  testInput: "user_server",
  settings: "user_config",
  orgProviders: "user_config",
  platform: "ambiguous",
  unknown: "ambiguous",
};

function resultCount(count: number): string {
  return `${count} ${count === 1 ? "result" : "results"}`;
}

function formatOneLine(breakdown: RunErrorBreakdown): string {
  if (breakdown.groups.length === 1) {
    return `${breakdown.groups[0].title}.`;
  }
  return breakdown.groups
    .map((group) => `${group.title} (${resultCount(group.count)}).`)
    .join(" ");
}

function formatRecordedErrors(breakdown: RunErrorBreakdown): {
  rawMessage: string;
  rawLabel: string;
} {
  const singleResult = breakdown.finished === 1 && breakdown.errored === 1;
  const totalEntries = breakdown.groups.reduce(
    (sum, group) => sum + group.errors.length,
    0,
  );
  const rawLabel = totalEntries === 1 ? "Recorded error" : "Recorded errors";

  if (breakdown.groups.length === 1) {
    const [group] = breakdown.groups;
    const rawMessage = group.errors
      .map((entry) =>
        singleResult && group.errors.length === 1
          ? entry.message
          : `${entry.message} (${resultCount(entry.count)})`,
      )
      .join("\n");
    return { rawMessage, rawLabel };
  }

  const sections = breakdown.groups
    .filter((group) => group.errors.length > 0)
    .map((group) => {
      const lines = group.errors.map(
        (entry) => `- ${entry.message} (${resultCount(entry.count)})`,
      );
      return `${group.title}:\n${lines.join("\n")}`;
    });
  return { rawMessage: sections.join("\n\n"), rawLabel };
}

function breakdownOrigin(breakdown: RunErrorBreakdown): ErrorOrigin {
  const origins = new Set(
    breakdown.groups.map((group) => CAUSE_ORIGIN[group.cause]),
  );
  return origins.size === 1 ? [...origins][0] : "ambiguous";
}

export function toNormalizedRunError(breakdown: RunErrorBreakdown): {
  error: NormalizedError;
  rawLabel: string;
} {
  const { rawMessage, rawLabel } = formatRecordedErrors(breakdown);
  const nextSteps = [
    ...new Set(breakdown.groups.map((group) => NEXT_STEPS[group.cause])),
  ];
  return {
    error: {
      slug: "eval/run_error_breakdown",
      title: breakdown.headline,
      oneLine: formatOneLine(breakdown),
      likelyCauses: [],
      nextSteps,
      docsAnchor: "/evaluate/troubleshooting",
      severity: "warning",
      origin: breakdownOrigin(breakdown),
      rawMessage,
    },
    rawLabel,
  };
}

function OrgProvidersBreakdownCard({
  error,
  rawLabel,
  projectId,
  className,
}: {
  error: NormalizedError;
  rawLabel: string;
  projectId?: string;
  className?: string;
}) {
  const appState = useOptionalSharedAppState();
  const organizationId = projectId
    ? (findProjectByAnyId(appState?.projects ?? {}, projectId)
        ?.organizationId ?? null)
    : null;
  const manageProviders = useOrgModelsHandoff(organizationId);

  return (
    <div
      className={cn("px-5 pb-3", className)}
      data-testid="run-error-breakdown"
    >
      <ErrorCard
        error={error}
        rawLabel={rawLabel}
        density="card"
        action={
          manageProviders
            ? { label: MANAGE_AI_PROVIDERS, onClick: manageProviders }
            : undefined
        }
      />
    </div>
  );
}

export function RunErrorBreakdownCard({
  breakdown,
  projectId,
  className,
}: {
  breakdown: RunErrorBreakdown | null;
  projectId?: string;
  className?: string;
}) {
  if (!breakdown) return null;

  const { error, rawLabel } = toNormalizedRunError(breakdown);
  const hasOrgProviders = breakdown.groups.some(
    (group) => group.cause === "orgProviders",
  );

  if (hasOrgProviders) {
    return (
      <OrgProvidersBreakdownCard
        error={error}
        rawLabel={rawLabel}
        projectId={projectId}
        className={className}
      />
    );
  }

  return (
    <div
      className={cn("px-5 pb-3", className)}
      data-testid="run-error-breakdown"
    >
      <ErrorCard error={error} rawLabel={rawLabel} density="card" />
    </div>
  );
}
