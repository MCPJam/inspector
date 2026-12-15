/**
 * What an Apps run request says to run: the picked checks, and the UI tool
 * the check `ui-tool-result-content-present` calls. The operator names that
 * tool as safe to call; the SDK takes it as the Apps suite's
 * `fixtures.toolCalls`. Both routes accept the same shape.
 */
import type { MCPAppsConformanceConfig } from "@mcpjam/sdk";
import type { z } from "zod";
import { conformanceCheckFields } from "./conformance-check-fields.js";
import { conformanceProbeFields } from "./conformance-probes.js";

/** The same shape as every other tool an operator names. */
const uiToolResultProbe = conformanceProbeFields.toolCallProbe;

/** The request fields both routes add to an Apps run request. */
export const appsRunFields = {
  /** Run only these checks, as picked before Run; absent ⇒ all of them. */
  checkIds: conformanceCheckFields.appsCheckIds,
  uiToolResultProbe,
};

/** The SDK config for a parsed request. Nothing is called without a named tool. */
export function appsRunSelection(parsed: {
  checkIds?: MCPAppsConformanceConfig["checkIds"];
  uiToolResultProbe?: z.infer<typeof uiToolResultProbe>;
}): Pick<MCPAppsConformanceConfig, "checkIds" | "fixtures"> {
  return {
    ...(parsed.checkIds ? { checkIds: parsed.checkIds } : {}),
    ...(parsed.uiToolResultProbe
      ? { fixtures: { toolCalls: [parsed.uiToolResultProbe] } }
      : {}),
  };
}
