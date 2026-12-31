import type { EvalSuiteRunListItem } from "../evals/types";
import {
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import { ResultBadge } from "@mcpjam/design-system/result-badge";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { Trash2 } from "lucide-react";
import { DropdownMenuItem } from "@mcpjam/design-system/dropdown-menu";
import { ProjectLinkRowActions } from "@/components/sharing/project-link-share";
import { buildEvaluatePath } from "@/lib/app-navigation";
import { cn } from "@/lib/utils";
import { runClientIdentity } from "../evals/helpers";
import { InfoHint } from "../evals/global-gates-info";
import {
  resolveRunOrigin,
  resolveRunOriginDetail,
  runOriginTitle,
  RUN_ORIGIN_META,
} from "@/lib/evals/run-origin";
import { RunClientsCell } from "../evals/run-clients-cell";
import {
  RunBranchCell,
  RunCommitCell,
  readRunGitMetadata,
  type RunGitMetadataValue,
} from "../evals/run-git-metadata";
import { projectRunRollup } from "../evals/project-run-suite-groups";
import {
  runEffectiveOutcome,
  type RunOutcomeFields,
} from "../evals/project-runs-table";
import type { ProjectRunRow } from "../evals/project-runs-table";
import type { ProjectRunHistoryDetail } from "../evals/use-project-run-history";
import {
  formatRunHistoryMetric,
  type SuiteRunHistoryRow,
} from "./suite-detail-model";
import { RunAccountCells } from "./run-account-facts";

type HintedColumn = "Latency" | "Tokens" | "Calls";
const isHintedColumn = (label: string): label is HintedColumn =>
  label === "Latency" || label === "Tokens" || label === "Calls";

export function EvaluateHistoryHeader({
  showSuite = false,
  showActions = false,
  showAccounts = false,
  hints,
}: {
  showSuite?: boolean;
  /** Adds the untitled last column that holds each row's delete button. */
  showActions?: boolean;
  /** Adds "Account", for runs that recorded their accounts. */
  showAccounts?: boolean;
  /** Text behind an ⓘ beside these column headers; absent renders none. */
  hints?: Partial<Record<HintedColumn, string>>;
}) {
  return (
    <TableHeader>
      <TableRow>
        {[
          "Run",
          ...(showSuite ? ["Suite"] : []),
          "Client",
          "Model",
          "Result",
          "Rate",
          "Platform",
          ...(showAccounts ? ["Account"] : []),
          "Commit",
          "Date",
          "Latency",
          "Tokens",
          "Calls",
        ].map((label) => (
          <TableHead key={label} className="whitespace-nowrap">
            {isHintedColumn(label) && hints?.[label] ? (
              <span className="inline-flex items-center gap-1">
                {label}
                <InfoHint
                  label={`About ${label}`}
                  className="border border-border bg-muted/50"
                >
                  {hints[label]}
                </InfoHint>
              </span>
            ) : (
              label
            )}
          </TableHead>
        ))}
        {showActions && (
          <TableHead className="w-px">
            <span className="sr-only">Actions</span>
          </TableHead>
        )}
      </TableRow>
    </TableHeader>
  );
}

/**
 * Stored outcomes only: a percentage is not enough to infer a run's verdict.
 *
 * Read through `runEffectiveOutcome`, the same rule the single-run rows use,
 * so a run that recorded `cancelled`, `timed_out` or `inconclusive` in its
 * `result` is reported as decided rather than as having no result at all.
 */
export function historyResult(rows: readonly RunOutcomeFields[]): string {
  if (rows.length === 0) return "No result";
  const outcomes = rows.map(runEffectiveOutcome);
  if (outcomes.some((it) => it === "running" || it === "pending"))
    return "Running";
  if (outcomes.some((it) => it === "grading")) return "Grading";
  if (outcomes.some((it) => it === "failed")) return "Failed";
  if (outcomes.some((it) => it === "timed_out")) return "Timed out";
  if (outcomes.some((it) => it === "cancelled")) return "Cancelled";
  // A real verdict, and NOT a failure: the run could not be measured well
  // enough to decide. Named rather than folded into either side.
  if (outcomes.some((it) => it === "inconclusive")) return "Inconclusive";
  if (outcomes.every((it) => it === "passed")) return "Passed";
  return "No result";
}

/** One glyph for every absent measurement in the row. */
const MISSING = "—";

function metricCell(
  value: number | null | undefined,
  kind: "number" | "duration",
): string {
  return value == null ? MISSING : formatRunHistoryMetric(value, kind);
}

function historyTimestamp(value: number): number | null {
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * One row, entirely unread.
 *
 * A launch is keyed by its runs' `runGroupId`, which is only known once the
 * run's detail has been read — so before that, a fanned-out launch is split
 * across one row per run and merges into one as the detail arrives. Rows
 * therefore appear, merge and renumber under the reader. Drawing a real row
 * out of half-read data reports run numbers and clients that are about to
 * change; this reports that the row is not known yet, which is the truth.
 */
export function EvaluateHistoryRowSkeleton({
  showSuite = false,
  showActions = false,
}: {
  showSuite?: boolean;
  showActions?: boolean;
}) {
  // Paired with the header above: one entry per column, sized to what the
  // loaded cell holds so the columns do not jump when the real row lands.
  const widths = [
    "w-6",
    ...(showSuite ? ["w-24"] : []),
    "w-16",
    "w-24",
    "w-14",
    "w-11",
    "w-10",
    "w-14",
    "w-28",
    "w-9",
    "w-9",
    "w-5",
    ...(showActions ? ["w-4"] : []),
  ];
  return (
    <TableRow aria-hidden data-testid="run-history-row-skeleton">
      {widths.map((width, index) => (
        <TableCell key={index}>
          <Skeleton className={cn("h-3", width)} />
        </TableCell>
      ))}
    </TableRow>
  );
}

/** One row per launch, preserving fan-out client/model pairs and loaded-data gaps. */
export function EvaluateHistoryRow({
  rows,
  projectId,
  details,
  historyRows,
  hostNamesById,
  showSuite = false,
  showActions = false,
  showAccounts = false,
  onDelete,
  onOpen,
  testId,
  highlighted = false,
}: {
  rows: ProjectRunRow[];
  projectId?: string | null;
  details: Map<string, ProjectRunHistoryDetail<EvalSuiteRunListItem>>;
  historyRows: Map<string, SuiteRunHistoryRow>;
  /** Current names for named hosts, so a renamed host is not shown stale. */
  hostNamesById?: ReadonlyMap<string, string | null>;
  showSuite?: boolean;
  /** Pairs with the header's `showActions`: the row keeps the column even
   *  when this caller may not delete it, so the columns stay aligned. */
  showActions?: boolean;
  /** Pairs with the header's `showAccounts`. */
  showAccounts?: boolean;
  /** Absent hides the button (no permission, or nothing to delete). */
  onDelete?: () => void;
  onOpen?: () => void;
  testId?: string;
  highlighted?: boolean;
}) {
  const representative = [...rows].sort(
    (a, b) => a.runNumber - b.runNumber || a._id.localeCompare(b._id),
  )[0];
  if (!representative) return null;
  const rollup = projectRunRollup(rows, details);
  const result = historyResult(rows);
  const resultTone = result === "Passed" ? "passed" : result === "Failed" ? "failed" : "neutral";
  // Parsed once per row and carried: the dedup key and the chips below read
  // the same value rather than re-parsing the CI metadata. Keep the branch
  // when every row sharing a commit agrees on it, and hide it when rows
  // sharing a commit come from different branches.
  const commitsByKey = new Map<
    string,
    {
      row: ProjectRunRow;
      git: RunGitMetadataValue | null;
      branchGit: RunGitMetadataValue | null;
    }
  >();
  for (const row of rows) {
    const git = readRunGitMetadata(row.ciMetadata);
    const key = JSON.stringify([
      resolveRunOrigin(row),
      git?.repository,
      git?.commitSha,
      git?.commitUrl,
    ]);
    const existing = commitsByKey.get(key);
    if (!existing) {
      commitsByKey.set(key, {
        row,
        git,
        branchGit: git?.branch ? git : null,
      });
    } else if (
      existing.branchGit &&
      (existing.branchGit.branch !== git?.branch ||
        existing.branchGit.branchUrl !== git?.branchUrl)
    ) {
      existing.branchGit = null;
    }
  }
  const commits = [...commitsByKey.values()];
  // The platform cell names WHERE the run came from, so it is keyed by origin
  // alone. Keying it by commit as well printed "GitHub Actions" once per
  // distinct commit in a launch that fanned out over several.
  const platforms = [
    ...new Map(
      rows.map((row) => [resolveRunOrigin(row) ?? "ui", row]),
    ).values(),
  ];
  const createdAt = historyTimestamp(representative.createdAt);
  const clientRows = rows.map(
    (row) =>
      historyRows.get(row._id) ?? {
        client: runClientIdentity(
          { client: row.client, namedHostId: row.namedHostId ?? undefined },
          hostNamesById,
        ).name,
        hostStyle: row.client?.hostStyle,
        clientId: row.client?.namedHostId,
        clientVersionId: row.client?.versionId,
        clientVersionNumber: row.client?.versionNumber,
        models: row.client?.modelId ? [row.client.modelId] : [],
      },
  );
  return (
    <TableRow
      data-testid={testId}
      data-highlighted={highlighted || undefined}
      className={cn(onOpen && "cursor-pointer", highlighted && "bg-muted/50")}
      {...(onOpen
        ? {
            tabIndex: 0,
            role: "button",
            "aria-label": `Open run #${representative.runNumber}`,
            onClick: onOpen,
            onKeyDown: (event: React.KeyboardEvent) => {
              if (event.target !== event.currentTarget) return;
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onOpen();
              }
            },
          }
        : {})}
    >
      <TableCell className="font-semibold">
        #{representative.runNumber}
      </TableCell>
      {showSuite && (
        <TableCell className="max-w-64 truncate font-medium">
          {representative.suiteName ?? "Deleted suite"}
        </TableCell>
      )}
      <TableCell>
        <RunClientsCell rows={clientRows} column="client" />
      </TableCell>
      <TableCell>
        <RunClientsCell rows={clientRows} column="model" />
      </TableCell>
      <TableCell>
        <div className="flex items-center gap-1.5">
          <ResultBadge tone={resultTone}>{result}</ResultBadge>
        </div>
      </TableCell>
      <TableCell
        className="whitespace-nowrap tabular-nums"
        title={
          rollup && rollup.total > 0
            ? `${rollup.passed}/${rollup.total} passed`
            : undefined
        }
      >
        <span>
          {rollup?.passRate != null ? `${rollup.passRate}%` : MISSING}
        </span>
        {/* Rendered, not just a tooltip: the counts behind the percentage are
            unreachable on touch and to a screen reader when they live in a
            `title` alone. */}
        {rollup && rollup.total > 0 ? (
          <span className="ml-1 text-[10px] text-muted-foreground">
            {rollup.passed}/{rollup.total}
          </span>
        ) : null}
      </TableCell>
      <TableCell>
        <div className="flex flex-wrap items-center gap-2">
          {platforms.map((row) => {
            const resolved = resolveRunOriginDetail(row);
            return (
              <span
                key={row._id}
                className="text-muted-foreground"
                title={runOriginTitle(resolved?.origin, resolved?.basis)}
              >
                {RUN_ORIGIN_META[resolved?.origin ?? "ui"].label}
              </span>
            );
          })}
        </div>
      </TableCell>
      {showAccounts ? (
        <RunAccountCells
          runs={rows.flatMap((row) => {
            const run = details.get(row._id)?.run;
            return run ? [run] : [];
          })}
        />
      ) : null}
      <TableCell>
        <div className="flex flex-wrap items-center gap-2">
          {commits.map(({ row, git, branchGit }) => (
            <span key={row._id} className="inline-flex items-center gap-1.5">
              {git?.commitSha || !branchGit ? <RunCommitCell git={git} /> : null}
              {branchGit ? <RunBranchCell git={branchGit} /> : null}
            </span>
          ))}
        </div>
      </TableCell>
      <TableCell className="whitespace-nowrap text-muted-foreground">
        {/* An unset or nonsensical timestamp is one missing cell, never a
            `toISOString()` that throws and unmounts the whole table. */}
        {createdAt == null ? (
          MISSING
        ) : (
          <time dateTime={new Date(createdAt).toISOString()}>
            {new Date(createdAt).toLocaleString(undefined, {
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            })}
          </time>
        )}
      </TableCell>
      <TableCell className="tabular-nums text-muted-foreground">
        {metricCell(rollup?.latencyP50, "duration")}
      </TableCell>
      <TableCell className="tabular-nums text-muted-foreground">
        {metricCell(rollup?.totalTokens, "number")}
      </TableCell>
      <TableCell className="tabular-nums text-muted-foreground">
        {metricCell(rollup?.toolCalls, "number")}
      </TableCell>
      {showActions && (
        <TableCell className="w-px pr-3">
          <ProjectLinkRowActions
            target={{
              projectId: onOpen
                ? (representative.runSummary?.projectId ?? projectId)
                : null,
              resourceType: "eval run",
              resourceName: [
                representative.suiteName,
                `Run #${representative.runNumber}`,
              ]
                .filter(Boolean)
                .join(" · "),
              path: buildEvaluatePath({
                type: "run-detail",
                suiteId: representative.suiteId,
                runId: representative._id,
              }),
            }}
          >
            {onDelete && (
              <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                <Trash2 aria-hidden />
                Delete run
              </DropdownMenuItem>
            )}
          </ProjectLinkRowActions>
        </TableCell>
      )}
    </TableRow>
  );
}
