import {
  formatGenerationServerDiscoveryError,
  NO_READ_ONLY_CASES_MESSAGE,
  NO_READ_ONLY_TOOLS_MESSAGE,
} from "@/shared/eval-generation-errors";
import { ErrorCode, WebRouteError } from "../routes/web/errors";
import type { ServerToolSnapshot } from "../utils/export-helpers";
import type { GeneratedTestCase } from "./eval-agent";

export function hasToolSnapshotCaptureError(
  snapshot: ServerToolSnapshot,
): boolean {
  return snapshot.servers.some(
    (server) =>
      typeof server.captureError === "string" &&
      server.captureError.trim().length > 0,
  );
}

export function assertToolSnapshotCaptured(snapshot: ServerToolSnapshot): void {
  const failedServers = snapshot.servers
    .map((server) => ({
      serverName: server.serverId,
      reason:
        typeof server.captureError === "string"
          ? server.captureError.trim()
          : "",
    }))
    .filter((entry) => entry.reason.length > 0);
  if (failedServers.length > 0) {
    throw new WebRouteError(
      502,
      ErrorCode.SERVER_UNREACHABLE,
      formatGenerationServerDiscoveryError({
        unreachableServers: [],
        refusedServers: failedServers,
      }),
    );
  }
}

/** Unknown tools are not implicitly read-only. Keep server identities for attachment matching. */
export function readOnlyGenerationSnapshot(
  snapshot: ServerToolSnapshot,
): ServerToolSnapshot {
  assertToolSnapshotCaptured(snapshot);
  // Unqualified tool names must not resolve to a write tool on another server.
  const ambiguous = new Set(
    snapshot.servers.flatMap((server) =>
      server.tools
        .filter((tool) => tool.annotations?.readOnlyHint !== true)
        .map((tool) => tool.name),
    ),
  );
  const servers = snapshot.servers.map((server) => ({
    ...server,
    tools: server.tools.filter(
      (tool) =>
        tool.annotations?.readOnlyHint === true && !ambiguous.has(tool.name),
    ),
  }));
  // MCPJam's own tools only read.
  if (
    !servers.some((server) => server.tools.length) &&
    !snapshot.builtInTools
  ) {
    throw new Error(NO_READ_ONLY_TOOLS_MESSAGE);
  }
  return { ...snapshot, servers };
}

/** Inspect all turns before the client reduces extra assertions. */
export function filterReadOnlyGeneratedCases(
  tests: GeneratedTestCase[],
  snapshot: ServerToolSnapshot,
) {
  const allowed = new Set(
    [
      ...snapshot.servers.flatMap((server) => server.tools),
      ...(snapshot.builtInTools ?? []),
    ].map((tool) => tool.name),
  );
  const result = tests.filter((test) => {
    const calls = [
      ...test.expectedToolCalls,
      ...(test.promptTurns ?? []).flatMap((turn) => turn.expectedToolCalls),
    ];
    if (!calls.every((call) => allowed.has(call.toolName))) return false;
    return (test.steps ?? []).every((step) => {
      if (step.kind === "toolCall") return allowed.has(step.toolName);
      // Widget interactions can mutate state even after a read-only render.
      if (step.kind === "interact") return false;
      if (step.kind !== "assert") return true;
      const assertion = step.assertion;
      if ("type" in assertion && assertion.type === "toolNeverCalled")
        return true;
      if ("toolName" in assertion)
        return (
          assertion.toolName === undefined || allowed.has(assertion.toolName)
        );
      if ("toolNames" in assertion)
        return assertion.toolNames.every((name) => allowed.has(name));
      return true;
    });
  });
  if (!result.length) throw new Error(NO_READ_ONLY_CASES_MESSAGE);
  return result;
}
