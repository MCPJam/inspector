import type { App } from "@modelcontextprotocol/ext-apps";
import type { PlatformReport } from "@mcpjam/sdk/platform";

export async function callReport<T>(app: Pick<App,"callServerTool">, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await app.callServerTool({ name, arguments: args });
  if (result.isError || !result.structuredContent) {
    const text = result.content?.find(block => block.type === "text");
    throw new Error(text?.type === "text" ? text.text : "The report could not be loaded. Try again.");
  }
  return result.structuredContent as T;
}

interface DocumentTools {
  registerTool(tool: {
    name: string; description: string; inputSchema: object;
    execute: (args: Record<string, unknown>) => unknown;
  }, options: { signal: AbortSignal }): void | Promise<void>;
}

/** WebMCP only operates on the version already opened by this reviewer. */
export function publishFindingTools(
  report: PlatformReport, select: (id: string) => void, onError: (error: Error) => void,
): () => void {
  const api = (document as Document & { modelContext?: DocumentTools }).modelContext;
  const controller = new AbortController();
  if (!api || report.documentVersion === null || !report.document) return () => controller.abort();
  const findings = report.document.findings;
  const context = { projectId: report.projectId, reportId: report.reportId, version: report.documentVersion };
  const options = { signal: controller.signal };
  const publish = async () => {
    await api.registerTool({ name: "get_review_context", description: "Identify the report version open for review.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false }, execute: () => context }, options);
    if (!controller.signal.aborted) await api.registerTool({ name: "select_finding",
      description: "Select a finding visible in the current report version.",
      inputSchema: { type: "object", required: ["findingId"], properties: { findingId: { type: "string" } }, additionalProperties: false },
      execute: ({ findingId }) => {
        const finding = findings.find(f => f.id === findingId);
        if (!finding || controller.signal.aborted) throw new Error("Choose a finding from the open report.");
        select(finding.id);
        return { ...context, findingId: finding.id };
      } }, options);
  };
  void publish().catch((error: unknown) => {
    if (!controller.signal.aborted) { controller.abort(); onError(error instanceof Error ? error : new Error("WebMCP is unavailable.")); }
  });
  return () => controller.abort();
}
