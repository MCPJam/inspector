import { Badge } from "@mcpjam/design-system/badge";
import { Clock3, Cpu, LoaderCircle } from "lucide-react";
import { HostChip } from "@/components/hosts/host-chip";
import { resolveHostLogo } from "@/lib/host-logo";
import { usePreferencesStoreWithDefaults } from "@/stores/preferences/preferences-provider";
import { runClientIdentity } from "../evals/helpers";
import type { EvalIteration, EvalSuiteRunListItem } from "../evals/types";
import { modelsFromRun } from "./run-launch-context";
import {
  NO_QUEUE,
  queueCountsLabel,
  runQueueCounts,
  sumQueueCounts,
} from "./run-queue-model";

const IN_FLIGHT = new Set(["pending", "running", "grading"]);

const STATUS_LABELS: Record<string, string> = {
  running: "Running",
  grading: "Grading",
  pending: "Pending",
  cancelled: "Cancelled",
  inconclusive: "Inconclusive",
  completed: "Completed",
};

export function runHeaderTargets(
  targets: readonly EvalSuiteRunListItem[],
  hostNamesById: ReadonlyMap<string, string | null>,
  iterations: readonly EvalIteration[] = [],
) {
  const rowsByRun = new Map<string, EvalIteration[]>();
  for (const row of iterations) {
    if (!row.suiteRunId) continue;
    const rows = rowsByRun.get(row.suiteRunId);
    if (rows) rows.push(row);
    else rowsByRun.set(row.suiteRunId, [row]);
  }
  return targets.map((run) => {
    const rows = rowsByRun.get(run._id) ?? [];
    const models = modelsFromRun(run, rows);
    const inFlight = IN_FLIGHT.has(run.status);
    const outcome =
      inFlight || !run.result || run.result === "pending"
        ? run.status
        : run.result;
    return {
      runId: run._id,
      client: runClientIdentity(run, hostNamesById),
      version: run.client?.versionNumber,
      models: models.length ? models : ["Client default"],
      statusLabel: STATUS_LABELS[outcome],
      inFlight,
      queue: inFlight ? runQueueCounts(run, rows) : NO_QUEUE,
    };
  });
}

type HeaderTargets = ReturnType<typeof runHeaderTargets>;

export function RunActivity({ targets }: { targets: HeaderTargets }) {
  const inFlight = targets.filter((target) => target.inFlight);
  const queue = sumQueueCounts(inFlight.map((target) => target.queue));
  const active =
    inFlight.find((target) => target.statusLabel === "Running") ??
    inFlight.find((target) => target.statusLabel === "Grading");
  const labels = new Set(
    targets.flatMap((target) =>
      target.statusLabel ? [target.statusLabel] : [],
    ),
  );
  const label =
    queueCountsLabel(queue) ??
    active?.statusLabel ??
    (inFlight.length ? "Pending" : labels.size === 1 ? [...labels][0] : null);
  const working = queue.running > 0 || (queue.queued === 0 && Boolean(active));

  return label ? (
    <Badge
      variant="outline"
      className="gap-1.5 bg-muted/40 py-1 text-sm"
      data-testid="run-header-decision-pill"
    >
      {working ? (
        <LoaderCircle
          aria-hidden
          className="text-pending motion-safe:animate-spin"
        />
      ) : inFlight.length ? (
        <Clock3 aria-hidden />
      ) : null}
      <span role="status" data-testid="run-header-pairing-decision">
        {label}
      </span>
    </Badge>
  ) : null;
}

export function RunClientGroups({ targets }: { targets: HeaderTargets }) {
  const theme = usePreferencesStoreWithDefaults((state) => state.themeMode);
  const groups = new Map<string, HeaderTargets>();
  for (const target of targets) {
    const key = JSON.stringify([
      target.client.key,
      target.client.name,
      target.version,
    ]);
    const group = groups.get(key);
    if (group) group.push(target);
    else groups.set(key, [target]);
  }
  const showActivity = targets.length > 1;

  return (
    <ul
      aria-label="Clients and models"
      className="flex min-w-0 flex-wrap gap-x-4 gap-y-2"
    >
      {[...groups].map(([key, group]) => {
        const { client, version } = group[0];
        const name = version ? `${client.name} v${version}` : client.name;
        const models = new Map(
          group.flatMap((target) => {
            const activity = showActivity
              ? (queueCountsLabel(target.queue) ?? target.statusLabel)
              : undefined;
            const labels = activity
              ? [target.models.join(", ")]
              : target.models;
            return labels.map(
              (model) =>
                [
                  JSON.stringify([
                    model,
                    activity,
                    target.inFlight && target.runId,
                  ]),
                  { model, activity },
                ] as const,
            );
          }),
        );
        return (
          <li
            key={key}
            className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5"
          >
            <HostChip
              name={name}
              logoSrc={resolveHostLogo(client, theme)}
              className="max-w-full border-border bg-background text-sm shadow-none"
            />
            {[...models].map(([modelKey, { model, activity }]) => (
              <Badge
                key={modelKey}
                variant="outline"
                className="min-w-0 max-w-full gap-1.5 whitespace-normal bg-muted/40 text-sm [overflow-wrap:anywhere] [&>svg]:shrink-0"
              >
                <Cpu aria-hidden />
                {model}
                {activity ? (
                  <span className="border-l pl-1.5 text-xs tabular-nums">
                    {activity}
                  </span>
                ) : null}
              </Badge>
            ))}
          </li>
        );
      })}
    </ul>
  );
}
