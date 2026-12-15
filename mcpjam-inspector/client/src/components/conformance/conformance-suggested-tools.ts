/**
 * Tools setup can put in an empty picker before Run.
 *
 * A tool is usable only when the server calls it read-only and its schema
 * accepts `{}`. The first match in the list (the dropdown's order) wins.
 * A key that is `null` was cleared and is left alone. A key that already
 * names a tool is left alone.
 */
import { absentParamHeaderDeclarations } from "@mcpjam/sdk/browser";
import {
  MISSING_NAME_HEADER_ERROR_CODE_CHECK,
  MISSING_NAME_HEADER_STATUS_CHECK,
  GROUP_LEADS,
} from "@/shared/conformance-own-input-probes";
import { UI_TOOL_RESULT_CHECK } from "@/shared/conformance-apps-probe";
import type { ConformanceProbes } from "@/shared/conformance-settings";
import { acceptsEmptyToolArguments } from "./conformance-tool-input";

/** The S488 check. Its picker is a dropdown only on the 2026 tool list. */
const ABSENT_HEADER_CHECK = "modern-param-header-not-expected-when-absent";

const NAME_HEADER_CHECKS = [
  [MISSING_NAME_HEADER_ERROR_CODE_CHECK, "missingNameHeaderErrorCodeProbe"],
  [MISSING_NAME_HEADER_STATUS_CHECK, "missingNameHeaderStatusProbe"],
] as const;

/** What the fill needs from a listed tool. */
export interface SuggestableTool {
  name: string;
  readOnly: boolean;
  inputSchema?: Record<string, unknown>;
  hasOutputSchema: boolean;
  linksUi: boolean;
}

function canCall(tool: SuggestableTool): boolean {
  return tool.readOnly && acceptsEmptyToolArguments(tool.inputSchema);
}

function firstName(
  tools: readonly SuggestableTool[],
  matches: (tool: SuggestableTool) => boolean,
): string | undefined {
  return tools.find((tool) => canCall(tool) && matches(tool))?.name;
}

/**
 * Fills each fillable key that is absent. Returns `probes` itself when
 * nothing changes, so a caller can skip a state update.
 */
export function withSuggestedTools(
  probes: ConformanceProbes,
  tools: {
    tools: readonly SuggestableTool[];
    differentHeaderCatalog?: boolean;
  },
  checkRuns: (checkId: string) => boolean,
): ConformanceProbes {
  const listed = tools.tools;
  let next: ConformanceProbes | undefined;
  const fill = (patch: Partial<ConformanceProbes>) => {
    next = { ...(next ?? probes), ...patch };
  };

  if (
    probes.toolCallProbe === undefined &&
    checkRuns(GROUP_LEADS.toolCallProbe)
  ) {
    const name = firstName(listed, (tool) => tool.hasOutputSchema);
    if (name) fill({ toolCallProbe: { toolName: name } });
  }

  // S128 and S129 call the output check's tool until they have one of their own.
  const outputTool = (next ?? probes).toolCallProbe;
  const inheritsOutput = Boolean(outputTool?.toolName);
  if (!inheritsOutput) {
    const name = firstName(listed, () => true);
    if (name) {
      const patch: Partial<ConformanceProbes> = {};
      for (const [checkId, key] of NAME_HEADER_CHECKS) {
        if (probes[key] === undefined && checkRuns(checkId))
          patch[key] = { toolName: name };
      }
      if (Object.keys(patch).length > 0) fill(patch);
    }
  }

  if (
    probes.absentParamHeaderProbe === undefined &&
    !tools.differentHeaderCatalog &&
    checkRuns(ABSENT_HEADER_CHECK)
  ) {
    const name = firstName(
      listed,
      (tool) => absentParamHeaderDeclarations(tool.inputSchema) !== undefined,
    );
    if (name) fill({ absentParamHeaderProbe: { toolName: name } });
  }

  if (
    probes.uiToolResultProbe === undefined &&
    checkRuns(UI_TOOL_RESULT_CHECK)
  ) {
    const name = firstName(listed, (tool) => tool.linksUi);
    if (name) fill({ uiToolResultProbe: { toolName: name } });
  }

  return next ?? probes;
}
