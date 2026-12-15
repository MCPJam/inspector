import type { ConformanceProbe } from "./conformance-settings";

/** The Apps check that calls a UI tool. It reads `uiToolResultProbe`. */
export const UI_TOOL_RESULT_CHECK = "ui-tool-result-content-present";

/** Whether the Apps picks run the check. A list absent means all of them. */
export function uiToolResultCheckRuns(
  appsPicked: readonly string[] | undefined,
): boolean {
  return appsPicked === undefined || appsPicked.includes(UI_TOOL_RESULT_CHECK);
}

/** What an Apps run request carries. The UI tool is named only while its check runs. */
export function appsRunOptions<Id extends string, Version extends string>(
  probe: ConformanceProbe | null | undefined,
  appsPicked: Id[] | undefined,
  pin: Version | "auto",
): {
  checkIds: Id[] | undefined;
  protocolVersion: Version | undefined;
  uiToolResultProbe?: ConformanceProbe;
} {
  return {
    checkIds: appsPicked,
    protocolVersion: pin === "auto" ? undefined : pin,
    ...(probe?.toolName.trim() && uiToolResultCheckRuns(appsPicked)
      ? { uiToolResultProbe: probe }
      : {}),
  };
}

/** A tool that links a UI resource: `_meta.ui.resourceUri`, or the older `_meta["ui/resourceUri"]`. */
export function linksUiResource(meta: unknown): boolean {
  if (!meta || typeof meta !== "object") return false;
  const { ui, "ui/resourceUri": legacy } = meta as Record<string, unknown>;
  const nested =
    ui && typeof ui === "object"
      ? (ui as Record<string, unknown>).resourceUri
      : undefined;
  return typeof nested === "string" || typeof legacy === "string";
}
