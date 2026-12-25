import { useCallback, useRef, useState } from "react";
import type { DirectoryFlow } from "@mcpjam/sdk/browser";
import { usePluginVersion, useProjectPlugin } from "@/hooks/usePluginImportApi";
import {
  getHostedReadinessReport,
  listServerReadinessRuns,
} from "@/lib/apis/directory-readiness-api";
import {
  createDirectorySubmission,
  listServerSubmissions,
} from "@/lib/apis/directory-submissions-api";
import { useReadinessResource } from "./use-readiness-resource";

const SCAN_LIMIT = 100;
type RunHistory = {
  checkedAt?: number;
  original?: Awaited<ReturnType<typeof getHostedReadinessReport>>["findings"];
  unavailable?: true;
};

export function useCheckSubmission(
  projectId: string,
  serverId: string,
  flowId: string,
  attempt: number,
) {
  const [createdId, setCreatedId] = useState<string>();
  const creating = useRef<Promise<string> | null>(null);
  const load = useCallback(
    async (signal: AbortSignal) => {
      const rows = await listServerSubmissions(
        projectId,
        serverId,
        signal,
        flowId,
      );
      return rows
        .filter((row) => row.serverId === serverId && row.flowId === flowId)
        .sort(
          (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
        )[0]?.id;
    },
    [projectId, serverId, flowId],
  );
  const record = useReadinessResource(load, attempt);
  const id = createdId ?? (record.state === "ready" ? record.value : undefined);

  function ensure() {
    if (id) return Promise.resolve(id);
    creating.current ??= createDirectorySubmission(
      { projectId, serverId, flowId },
      `ui-check-${serverId}-${flowId}`,
    )
      .then(({ id: created }) => {
        setCreatedId(created);
        return created;
      })
      .finally(() => {
        creating.current = null;
      });
    return creating.current;
  }

  return { id, state: record.state, ensure };
}

export function useResultHistory(
  projectId: string,
  serverId: string,
  readinessKind: DirectoryFlow["directory"],
  submissionId?: string,
  resultsRunId?: string,
  plugins?: readonly { pluginId: string }[],
): RunHistory | undefined {
  const loadRuns = useCallback(
    async (signal: AbortSignal) => {
      const rows = await listServerReadinessRuns(
        { projectId, serverId, readinessKind },
        SCAN_LIMIT,
        signal,
      );
      const completed = rows.filter(
        (row) => row.submissionId === submissionId && row.status === "completed",
      );
      return { completed, current: completed.find((run) => run.id === resultsRunId), capped: rows.length === SCAN_LIMIT };
    },
    [projectId, serverId, readinessKind, submissionId, resultsRunId],
  );
  const history = useReadinessResource(submissionId && resultsRunId ? loadRuns : undefined);
  const rows = history.state === "ready" ? history.value : undefined;
  const current = rows?.current;
  const isChatgpt = readinessKind === "openai";
  const versionId = isChatgpt && !rows?.capped ? current?.pluginVersionId : undefined;
  const resultPackage = usePluginVersion(plugins?.length ? versionId : undefined)?.pluginId;
  const packageId = plugins?.find(({ pluginId }) => pluginId === resultPackage)?.pluginId;
  const plugin = useProjectPlugin(packageId);
  // The oldest run on a full page is not a confirmed baseline.
  const baselineId = rows?.capped ? undefined : rows?.completed.filter((run) =>
    !isChatgpt || plugin?.versions.some(({ pluginVersionId }) => pluginVersionId === run.pluginVersionId),
  ).at(-1)?.id;
  const loadReport = useCallback(
    (signal: AbortSignal) => getHostedReadinessReport(baselineId ?? "", signal, projectId),
    [baselineId, projectId],
  );
  const needsReport = current && baselineId && baselineId !== current.id;
  const report = useReadinessResource(needsReport ? loadReport : undefined);
  if (
    (submissionId && resultsRunId && history.state === "loading") ||
    (versionId && (!plugins || (plugins.length > 0 && !resultPackage))) ||
    (packageId && !plugin) ||
    (needsReport && report.state === "loading")
  ) return undefined;
  const checkedAt = current?.updatedAt;
  if (current && baselineId === current.id) return { checkedAt };
  if (current && report.state === "ready") return { checkedAt, original: report.value.findings };
  return { checkedAt, unavailable: true };
}
