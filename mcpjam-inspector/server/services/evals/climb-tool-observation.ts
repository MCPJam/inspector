import { canonicalDigest, type MCPClientManager } from "@mcpjam/sdk";
import {
  getManagerConnections,
  managerAccountsAtRun,
} from "../../utils/mcp-connections.js";
import { logger } from "../../utils/logger.js";
import { servedMockVersion } from "../../utils/mock-servers.js";
import {
  hasServiceCredential,
  serviceCredentialHeaders,
} from "../service-credential.js";
import type { SuiteRunRecorder } from "./recorder.js";
import { requireConvexHttpUrl } from "./route-helpers.js";
import type { collectToolDeclarations } from "./transcript-evidence.js";

export async function recordClimbToolObservation(
  recorder: SuiteRunRecorder | null | undefined,
  iterationId: string | undefined,
  manager: MCPClientManager,
  observed: ReturnType<typeof collectToolDeclarations>,
  selectedServers: readonly string[],
  model: string,
) {
  if (!recorder?.experiment || !iterationId || !hasServiceCredential()) return;
  const attemptId = recorder.executionAttemptIdFor?.(iterationId);
  const serverId = recorder.experiment.mockServerId;
  if (!attemptId || !selectedServers.includes(serverId)) return;
  try {
    const group = getManagerConnections(manager)?.[serverId];
    if (group && group.length !== 1) return;
    const key = group?.[0]?.key ?? serverId;
    const mockVersion = servedMockVersion(manager.getServerConfig(key));
    if (!mockVersion) return;
    const account = managerAccountsAtRun(manager).find(
      (entry) => entry.serverId === serverId,
    );
    if (!account) return;
    const tools = (observed.toolDeclarations ?? [])
      .filter((tool) => tool.serverKey === key)
      .map(({ serverKey, ...declaration }) => declaration)
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const status =
      tools.length <= 512 &&
      new Set(tools.map((tool) => tool.name)).size === tools.length
        ? observed.declarationsCaptured
        : "partial";
    const response = await fetch(
      new URL("/internal/v1/climb-tool-observation", requireConvexHttpUrl()),
      {
        method: "POST",
        redirect: "error",
        headers: {
          ...serviceCredentialHeaders(),
          "content-type": "application/json",
        },
        signal: AbortSignal.timeout(5_000),
        body: JSON.stringify({
          runId: recorder.runId,
          iterationId,
          observation: {
            attemptId,
            serverId,
            mockVersion,
            status,
            model,
            accountDigest: canonicalDigest(
              [...new Set(account.connectionIds)].sort(),
            ),
            ...(status === "complete"
              ? { digest: canonicalDigest(tools) }
              : {}),
          },
        }),
      },
    );
    if (!response.ok)
      logger.warn("[evals] Climb tool observation was refused", {
        iterationId,
        status: response.status,
      });
  } catch (error) {
    logger.warn("[evals] Climb tool observation unavailable", {
      iterationId,
      reason: error instanceof Error ? error.name : typeof error,
    });
  }
}
