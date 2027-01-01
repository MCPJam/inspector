/** One preparation path for Inspector, cloud CLI and MCP. All I/O belongs to the caller. */
import {
  APPS_CHECK_CATALOG,
  CONFORMANCE_CHECK_METADATA,
  MCP_APPS_CHECK_IDS,
  MCP_CHECK_IDS,
  MCP_READINESS_IDS,
  MCP_TASKS_CHECK_IDS,
  MCP_TASKS_TOOL_CHECK_IDS,
  PROTOCOL_CHECK_CATALOG,
  READINESS_CATALOG,
  TASKS_CHECK_CATALOG,
  type AutofillCorrection,
  type AutofillHistory,
  type AutofillSuggestion,
  type AutofillTool,
  type MCPCheckId,
  type MCPReadinessId,
} from "@mcpjam/sdk/browser";
import {
  checkToolProbe,
  leadCopy,
  probeKeyFor,
  runnableSelection,
  runsWithPin,
  type ConformanceProbes,
  type ConformanceSelection,
  type ProtocolVersionPin,
} from "./conformance-settings";
import { ownInputProbeKey } from "./conformance-own-input-probes";
import {
  UI_TOOL_RESULT_CHECK,
  uiToolResultCheckRuns,
} from "./conformance-apps-probe";
import { isPromptOverrideCheck } from "./conformance-prompt-overrides";
import {
  chooseTool,
  preparePrompt,
  prepareEvents,
} from "./conformance-autofill-candidates";

export { acceptsAutofillArguments } from "@mcpjam/sdk/browser";
export type {
  AutofillTool,
  AutofillHistory,
  AutofillCorrection,
  AutofillSuggestion,
};

export interface AutofillPrompt {
  name: string;
  description?: string;
  arguments?: readonly {
    name: string;
    required?: boolean;
    description?: string;
  }[];
}

export interface AutofillEvent {
  name: string;
  delivery?: readonly string[];
  inputSchema?: Record<string, unknown>;
  denied?: boolean;
  replayLimit?: number;
}

export interface ConformanceAutofillInput {
  tools: readonly AutofillTool[];
  prompts?: readonly AutofillPrompt[];
  events?: readonly AutofillEvent[];
  eventCheckIds?: readonly string[];
  selection?: ConformanceSelection;
  probes?: ConformanceProbes;
  version: ProtocolVersionPin;
  history?: readonly AutofillHistory[];
  corrections?: readonly AutofillCorrection[];
  suggestions?: readonly AutofillSuggestion[];
  /** Only scalar facts found through this connection's authorized lookups. */
  verifiedValues?: readonly unknown[];
  suites: readonly string[];
  /** Describe a reviewed draft exactly as it is, without picking new calls. */
  reviewOnly?: boolean;
}

export interface AutofillCheck {
  checkId: string;
  suite: "protocol" | "apps" | "tasks" | "oauth" | "events";
  description: string;
  source: "ai" | "manual" | "missing";
  toolName?: string;
  arguments?: Record<string, unknown>;
  scope?: string;
  mayWrite?: boolean;
}

export interface ConformanceAutofillPlan {
  probes: ConformanceProbes;
  selection: ConformanceSelection;
  checks: AutofillCheck[];
}

export const SCOPE_CHECK = "oauth_insufficient_scope_403";

export function planConformanceAutofill(
  input: ConformanceAutofillInput,
): ConformanceAutofillPlan {
  const { suites, version, probes: current = {} } = input;
  const selection = runnableSelection(input.selection, version) ?? {};
  const probes = { ...current };
  const checks: AutofillCheck[] = [];
  const requirements = { ...input, verified: new Set(input.verifiedValues) };
  const missing = new Set<string>();
  function collect(check: AutofillCheck) {
    checks.push(check);
    if (check.source === "missing") missing.add(check.checkId);
  }

  function protocolCheck(
    checkId: MCPCheckId | MCPReadinessId,
    description: string,
  ) {
    if (
      !runsWithPin(
        checkId,
        version,
        selection.protocol,
        selection.protocolAdvice,
      )
    )
      return;
    const key = probeKeyFor(checkId);
    if (key && key !== "tasksProbe") {
      const { check, value } = chooseTool(
        requirements,
        { suite: "protocol", checkId, description },
        checkToolProbe(current, checkId),
      );
      collect(check);
      const own = ownInputProbeKey(checkId);
      if (own) {
        // Undefined inherits the lead. Never inherit a new lead by accident.
        probes[own] = value ? leadCopy(own, value) : null;
      } else if (value) probes[key] = value;
    } else if (
      isPromptOverrideCheck(checkId) &&
      (input.prompts?.length || current.promptOverrides?.[checkId])
    ) {
      const { check, value } = preparePrompt(requirements, {
        suite: "protocol",
        checkId,
        description,
      });
      collect(check);
      if (value)
        probes.promptOverrides = {
          ...probes.promptOverrides,
          [checkId]: value,
        };
    }
  }

  if (suites.includes("protocol") && selection.protocol?.length !== 0) {
    for (const id of selection.protocol ?? MCP_CHECK_IDS) {
      protocolCheck(id, PROTOCOL_CHECK_CATALOG[id].description);
    }
    for (const id of selection.protocolAdvice ?? MCP_READINESS_IDS) {
      protocolCheck(id, READINESS_CATALOG[id].description);
    }
  }
  if (suites.includes("apps") && uiToolResultCheckRuns(selection.apps)) {
    const { check, value } = chooseTool(
      requirements,
      {
        suite: "apps",
        checkId: UI_TOOL_RESULT_CHECK,
        description: APPS_CHECK_CATALOG[UI_TOOL_RESULT_CHECK].description,
      },
      current.uiToolResultProbe,
    );
    collect(check);
    if (value) probes.uiToolResultProbe = value;
  }
  if (suites.includes("tasks")) {
    for (const checkId of MCP_TASKS_TOOL_CHECK_IDS) {
      if (selection.tasks && !selection.tasks.includes(checkId)) continue;
      const { check, value } = chooseTool(
        requirements,
        {
          suite: "tasks",
          checkId,
          description: TASKS_CHECK_CATALOG[checkId].description,
        },
        current.tasksOverrides?.[checkId] ?? current.tasksProbe,
      );
      collect(check);
      if (value)
        probes.tasksOverrides = { ...probes.tasksOverrides, [checkId]: value };
    }
  }
  if (suites.includes("oauth") && selection.oauth !== false) {
    const { check, value } = chooseTool(
      requirements,
      {
        suite: "oauth",
        checkId: SCOPE_CHECK,
        description: CONFORMANCE_CHECK_METADATA[SCOPE_CHECK].summary,
      },
      current.insufficientScopeProbe,
    );
    collect(check);
    if (value) probes.insufficientScopeProbe = value;
  }
  if (suites.includes("events")) prepareEvents(requirements, probes, collect);

  // Missing picks normally stay visible in the report. A Tasks run without a
  // pick can silently call the first advertised task tool, so explicitly narrow
  // its selection. Never send a manual draft that failed validation either.
  const invalid = new Set(
    checks
      .filter((c) => c.source === "missing" && c.toolName)
      .map((c) => c.checkId),
  );
  if (MCP_TASKS_TOOL_CHECK_IDS.some((id) => missing.has(id)))
    selection.tasks = (selection.tasks ?? MCP_TASKS_CHECK_IDS).filter(
      (id) => !missing.has(id),
    );
  if (MCP_CHECK_IDS.some((id) => invalid.has(id)))
    selection.protocol = (selection.protocol ?? MCP_CHECK_IDS).filter(
      (id) => !invalid.has(id),
    );
  if (MCP_READINESS_IDS.some((id) => invalid.has(id)))
    selection.protocolAdvice = (
      selection.protocolAdvice ?? MCP_READINESS_IDS
    ).filter((id) => !invalid.has(id));
  if (invalid.has(UI_TOOL_RESULT_CHECK))
    selection.apps = (selection.apps ?? MCP_APPS_CHECK_IDS).filter(
      (id) => !invalid.has(id),
    );
  // OAuth is a single flow. An absent probe still runs the other steps.
  if (invalid.has(SCOPE_CHECK) && probes.insufficientScopeProbe?.scope)
    delete probes.insufficientScopeProbe;
  return { probes, selection, checks };
}
