import type { CallToolResult } from "@modelcontextprotocol/client";
import { ToolPart } from "@/components/chat-v2/thread/parts/tool-part";
import { useClientPageDevtools } from "@/components/client-workspace/client-page-devtools";
import type { ThreadAppHandle } from "./thread-app-api";
import type { AppRow } from "./ThreadAppPanel";

/**
 * What a result-only quick action returned. The Tools tab's `ResultsPanel`
 * is a Playground tool, so only a surface whose handle carries it shows the
 * result there; everywhere else it appears as the conversation shows a tool
 * call's result, in the thread's own tool card.
 */
export function RetainedAppResult({
  row,
  handle,
}: {
  row: AppRow;
  handle: ThreadAppHandle;
}) {
  const ResultsPanel = useClientPageDevtools()?.view("results-panel");
  return (
    <div className="min-h-0 flex-1 overflow-auto p-4">
      {ResultsPanel ? (
        <ResultsPanel
          error=""
          result={row.result as CallToolResult}
          structuredContentValid={undefined}
          serverName={row.server.name}
        />
      ) : (
        <ToolPart
          part={{
            type: "dynamic-tool",
            toolName: row.declaration.toolName,
            toolCallId: handle.operationId,
            state: "output-available",
            input: undefined,
            output: row.result,
          }}
          serverId={row.server.name}
          resourceServerId={row.server.serverId}
        />
      )}
    </div>
  );
}
