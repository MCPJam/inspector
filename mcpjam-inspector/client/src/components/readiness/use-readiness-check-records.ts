import { useCallback, useRef, useState } from "react";
import type { DirectoryFlow } from "@mcpjam/sdk/browser";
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
  packageVersions?: readonly { pluginVersionId: string }[],
): RunHistory | undefined {
  const load = useCallback(
    async (signal: AbortSignal): Promise<RunHistory> => {
      const rows = await listServerReadinessRuns(
        { projectId, serverId, readinessKind },
        SCAN_LIMIT,
        signal,
      );
      const completed = rows.filter((row) =>
        row.submissionId === submissionId && row.status === "completed" &&
        (readinessKind !== "openai" || packageVersions?.some(
          (version) => version.pluginVersionId === row.pluginVersionId,
        )),
      );
      const current = completed.find((run) => run.id === resultsRunId);
      // The oldest run on a full page is not a confirmed baseline.
      if (rows.length === SCAN_LIMIT || !current) {
        return { checkedAt: current?.updatedAt, unavailable: true };
      }
      const baseline = completed.at(-1) ?? current;
      try {
        const original =
          baseline.id === current.id
            ? undefined
            : (await getHostedReadinessReport(baseline.id, signal, projectId))
                .findings;
        return { checkedAt: current.updatedAt, original };
      } catch {
        return { checkedAt: current.updatedAt, unavailable: true };
      }
    },
    [projectId, serverId, readinessKind, submissionId, resultsRunId, packageVersions],
  );
  const history = useReadinessResource(
    submissionId && resultsRunId ? load : undefined,
  );
  if (history.state === "error") return { unavailable: true };
  return history.state === "ready" ? history.value : undefined;
}
