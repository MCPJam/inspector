import type { PlatformReportSummary } from "@mcpjam/sdk/platform";
import type { App } from "@modelcontextprotocol/ext-apps";
import { callReport } from "./bridge";

type Grant = { native?: boolean; message?: string };
export interface ActionResult {
  committed: boolean;
  message?: string;
  report?: Pick<
    PlatformReportSummary,
    "projectId" | "reportId" | "productName" | "step" | "latestVersion"
  >;
}
/** Invoked by a visible button after reviewing its exact inputs. The receipt stays inside the App. */
export async function approveReportAction(
  app: App,
  action: string,
  values: Record<string, unknown>,
): Promise<ActionResult> {
  const result = await app.callServerTool({
    name: "prepare_report_action",
    arguments: { action, values },
  });
  const grant = result.structuredContent as Grant | undefined;
  const receipt = result._meta?.["mcpjam/reportConfirmation"];
  if (result.isError || (!grant?.native && typeof receipt !== "string"))
    throw new Error(
      grant?.message ?? "Couldn't prepare this approval. Review the action and try again.",
    );
  return callReport<ActionResult>(app, action, {
    ...values,
    ...(typeof receipt === "string" ? { receipt } : {}),
  });
}
