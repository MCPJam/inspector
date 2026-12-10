import { absentParamHeaderDeclarations, isTasksToolCheck } from "@mcpjam/sdk/browser";
import { TasksSuiteDefaults, TasksCheckOverride } from "./TasksCheckOverride";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ServerWithName } from "@/hooks/use-app-state";
import { isPromptOverrideCheck } from "@/shared/conformance-prompt-overrides";
import {
  isHttpServer,
  type ConformanceSelection,
  type ProtocolVersionPin,
} from "@/hooks/use-conformance-run";
import {
  INPUT_REQUEST_KEYS_CHECK,
  LOGGING_CAPABILITY_CHECK,
  LOG_LEVEL_ADVICE,
  MISSING_NAME_HEADER_ERROR_CODE_CHECK,
  MISSING_NAME_HEADER_STATUS_CHECK,
  PARAM_HEADER_MISMATCH_REJECTED_CHECK,
  STREAM_NOTIFICATIONS_CHECK,
  probeInputStatus,
  promptSelectionInputStatus,
  PROBE_KEYS,
  SERVER_REQUESTS_CHECK,
  probeKeyFor,
  probesApply,
  protocolProbesFor,
  taskProbePartIsSelected,
  type ConformanceProbes,
} from "@/hooks/use-conformance-probes";
import { ConformanceCheckPicker } from "./ConformanceCheckPicker";
import { ProbeCheckExtra, useProbeTools } from "./ConformanceProbeField";
import { PromptCheckOverride } from "./PromptCheckOverride";
import {
  INSUFFICIENT_SCOPE_CHECK,
  InsufficientScopeField,
} from "./InsufficientScopeField";
import { UiToolResultField } from "./UiToolResultField";
import {
  UI_TOOL_RESULT_CHECK,
  uiToolResultCheckRuns,
} from "@/shared/conformance-apps-probe";
import { oauthCatalog, useNewChecksEnabled } from "./conformance-catalogs";
import { acceptsToolArguments } from "./conformance-tool-input";

const OAUTH_CHECK_TITLE = oauthCatalog().find(
  (entry) => entry.id === INSUFFICIENT_SCOPE_CHECK,
)?.title;

/** One editor for setup drafts and server defaults. */
export function ConformanceChecksEditor({
  server,
  versionPin,
  selection,
  onChange,
  probes,
  onProbesChange,
  onValidChange,
  defaultsMode = false,
}: {
  server?: ServerWithName | null;
  versionPin: ProtocolVersionPin;
  selection: ConformanceSelection;
  onChange: (selection: ConformanceSelection) => void;
  probes: ConformanceProbes;
  onProbesChange: (probes: ConformanceProbes) => void;
  onValidChange: (valid: boolean) => void;
  defaultsMode?: boolean;
}) {
  const [probeValid, setProbeValid] = useState<Record<string, boolean>>({});
  const newChecks = useNewChecksEnabled();
  const protocolProbes = Boolean(
    server && isHttpServer(server) && (defaultsMode || probesApply(versionPin)),
  );
  // The Tasks suite default, and a Tasks row's field once opened, show even
  // with the suite off, so the tools load either way.
  const probeServer = server ?? null;
  const probeTools = useProbeTools(probeServer);
  const invalidProbeArguments = useMemo(
    () =>
      new Set(
        PROBE_KEYS.filter((key) => {
          const probe = probes[key];
          if (!probe || (key === "absentParamHeaderProbe" && probeTools.differentHeaderCatalog)) return false;
          const tool = probeTools.tools.find(
            (item) => item.name === probe.toolName,
          );
          return (
            tool?.inputSchema !== undefined &&
            acceptsToolArguments(tool.inputSchema, probe.arguments ?? {}) ===
              false
          );
        }),
      ),
    [probes, probeTools.tools, probeTools.differentHeaderCatalog],
  );
  // The advice's own log tool counts only while a logging check is picked.
  const usedProbes = protocolProbesFor(probes, selection.protocol);
  const overrideFor = (checkId: string) =>
    isTasksToolCheck(checkId)
      ? usedProbes.tasksOverrides?.[checkId]
      : checkId === LOG_LEVEL_ADVICE
        ? usedProbes.logLevelOverride
        : checkId === STREAM_NOTIFICATIONS_CHECK
          ? usedProbes.streamNotificationsProbe
          : checkId === SERVER_REQUESTS_CHECK
            ? usedProbes.serverRequestsProbe
            : checkId === INPUT_REQUEST_KEYS_CHECK
              ? usedProbes.inputRequestKeysProbe
              : checkId === MISSING_NAME_HEADER_ERROR_CODE_CHECK
                ? usedProbes.missingNameHeaderErrorCodeProbe
                : checkId === MISSING_NAME_HEADER_STATUS_CHECK
                  ? usedProbes.missingNameHeaderStatusProbe
                  : checkId === PARAM_HEADER_MISMATCH_REJECTED_CHECK
                    ? usedProbes.paramHeaderMismatchRejectedProbe
                    : undefined;
  const protocolPicked = (id: string) => {
    const { protocol, protocolAdvice } = selection;
    if (id !== LOG_LEVEL_ADVICE)
      return !protocol || (protocol as string[]).includes(id);
    // The advice runs only with at least one protocol check.
    return (
      (!protocol || protocol.length > 0) &&
      (!protocolAdvice || (protocolAdvice as string[]).includes(id))
    );
  };
  const promptValidationContext = `prompt:${probeServer?.name ?? ""}:${probeServer?.connectionStatus ?? ""}:`;
  const previousPromptValidationContext = useRef(promptValidationContext);
  const promptValidationContextChanged =
    previousPromptValidationContext.current !== promptValidationContext;
  // The parts whose draft blocks Run. A protocol field reports as
  // "row|part", and only a picked row's report counts: an off row's field,
  // shown while it is open, is not used. Opened beside the picked log level
  // advice, it is a second log tool field, so closing it must clear only its
  // own report.
  const blocking = Object.entries(probeValid).flatMap(([report, ok]) => {
    if (ok) return [];
    if (report.startsWith("prompt:")) {
      const id = report.slice(promptValidationContext.length);
      return !promptValidationContextChanged &&
        report.startsWith(promptValidationContext) &&
        protocolPicked(id)
        ? [id]
        : [];
    }
    // OAuth runs every check as one flow, so its field counts whenever the
    // suite runs.
    if (report === INSUFFICIENT_SCOPE_CHECK)
      return selection.oauth !== false ? [report] : [];
    if (report === UI_TOOL_RESULT_CHECK)
      return uiToolResultCheckRuns(selection.apps) ? [report] : [];
    const at = report.indexOf("|");
    if (at < 0)
      return taskProbePartIsSelected(report, probes, selection.tasks, newChecks)
        ? [report]
        : [];
    return protocolPicked(report.slice(0, at)) ? [report.slice(at + 1)] : [];
  });
  const inputStatusFor = (checkId: string) => {
    const override = overrideFor(checkId);
    if (override) {
      const tool = probeTools.tools.find(
        (item) => item.name === override.toolName,
      );
      return blocking.includes(checkId) ||
        (tool?.inputSchema !== undefined &&
          acceptsToolArguments(tool.inputSchema, override.arguments ?? {}) ===
            false)
        ? "missing"
        : probeInputStatus(checkId, usedProbes);
    }
    const key = probeKeyFor(checkId);
    // A row's own field can hold an unparsed draft while it still inherits.
    return key &&
      (invalidProbeArguments.has(key) ||
        blocking.includes(key) ||
        blocking.includes(checkId))
      ? "missing"
      : probeInputStatus(checkId, usedProbes);
  };
  const hasHeaderTool = useMemo(
    () => probeTools.tools.some((tool) => absentParamHeaderDeclarations(tool.inputSchema)),
    [probeTools.tools],
  );
  const checkNotApplicable = (suite: string, checkId: string) => {
    if (suite !== "protocol" || !protocolProbes || probeTools.status !== "ready" || probeTools.truncated) return;
    const key = probeKeyFor(checkId);
    // S128, S129 and S124 share the output check's key but may call any tool.
    if (key === "toolCallProbe" && checkId !== MISSING_NAME_HEADER_ERROR_CODE_CHECK && checkId !== MISSING_NAME_HEADER_STATUS_CHECK && checkId !== PARAM_HEADER_MISMATCH_REJECTED_CHECK && !probes.toolCallProbe && !probeTools.tools.some((tool) => tool.hasOutputSchema))
      return "No tool on this server declares an output schema, so this check does not apply.";
    if (key === "absentParamHeaderProbe" && !probeTools.differentHeaderCatalog && !probes.absentParamHeaderProbe && !hasHeaderTool)
      return "No tool on this server has an optional argument that maps to a header.";
    return undefined;
  };
  // A connected server's tools are on their way: the first render is "idle"
  // before the fetch starts. Until they land, a check's input status (a task
  // tool picked automatically, an output check that does not apply) is a
  // guess that would move the counts.
  const inputsSettling =
    probeServer?.connectionStatus === "connected" &&
    (probeTools.status === "idle" || probeTools.status === "loading");
  const valid = blocking.length === 0;
  useEffect(() => {
    if (promptValidationContextChanged) {
      previousPromptValidationContext.current = promptValidationContext;
      setProbeValid((current) => {
        const next = Object.fromEntries(
          Object.entries(current).filter(([report]) => !report.startsWith("prompt:")),
        );
        return Object.keys(next).length === Object.keys(current).length
          ? current
          : next;
      });
    }
    onValidChange(valid);
  }, [
    valid,
    onValidChange,
    promptValidationContextChanged,
    promptValidationContext,
  ]);
  return (
    <ConformanceCheckPicker
      versionPin={versionPin}
      selection={selection}
      onChange={onChange}
      showAdvice
      defaultOpen={defaultsMode}
      renderSuiteExtra={(suite) =>
        suite === "tasks" && probeServer ? (
          <TasksSuiteDefaults
            tools={probeTools}
            probes={probes}
            onChange={onProbesChange}
            onValidChange={(part, valid) =>
              setProbeValid((prev) => ({ ...prev, [part]: valid }))
            }
          />
        ) : null
      }
      renderCheckExtra={
        probeServer
          ? (suite, checkId, isPicked, checkTitle, opened) => {
              // An off row shows its field while open, as if picked.
              const shown = (id: string) =>
                isPicked(id) || (opened && id === checkId);
              return suite === "tasks" ? (
                <TasksCheckOverride
                  checkId={checkId}
                  checkTitle={checkTitle(checkId)}
                  picked={shown(checkId)}
                  tools={probeTools}
                  probes={probes}
                  onChange={onProbesChange}
                  onValidChange={(part, valid) =>
                    setProbeValid((prev) => ({ ...prev, [part]: valid }))
                  }
                />
              ) : suite === "apps" ? (
                checkId === UI_TOOL_RESULT_CHECK ? (
                  <UiToolResultField
                    tools={probeTools}
                    probe={probes.uiToolResultProbe}
                    checkTitle={checkTitle(checkId)}
                    onChange={(next) => {
                      const all = { ...probes };
                      if (next) all.uiToolResultProbe = next;
                      else delete all.uiToolResultProbe;
                      onProbesChange(all);
                    }}
                    onValidChange={(valid) =>
                      setProbeValid((prev) => ({
                        ...prev,
                        [UI_TOOL_RESULT_CHECK]: valid,
                      }))
                    }
                  />
                ) : null
              ) : suite === "protocol" &&
                isPromptOverrideCheck(checkId) &&
                isHttpServer(probeServer) ? (
                // The Protocol suite runs only over HTTP, so a stdio pick
                // would never be used.
                <PromptCheckOverride
                  key={`${promptValidationContext}${checkId}:${probes.promptOverrides?.[checkId]?.promptName ?? ""}`}
                  server={probeServer}
                  picked={shown(checkId)}
                  override={probes.promptOverrides?.[checkId]}
                  onChange={(override) => {
                    const promptOverrides = { ...(probes.promptOverrides ?? {}) };
                    if (override) promptOverrides[checkId] = override;
                    else delete promptOverrides[checkId];
                    onProbesChange({
                      ...probes,
                      promptOverrides:
                        Object.keys(promptOverrides).length > 0
                          ? promptOverrides
                          : undefined,
                    });
                  }}
                  onInvalidChange={(valid) =>
                    setProbeValid((prev) => ({
                      ...prev,
                      [`${promptValidationContext}${checkId}`]: valid,
                    }))
                  }
                />
              ) : suite === "protocol" &&
                protocolProbes &&
                !checkNotApplicable(suite, checkId) ? (
                <ProbeCheckExtra
                  checkId={checkId}
                  checkTitle={checkTitle}
                  isPicked={shown}
                  tools={probeTools}
                  probes={probes}
                  onProbesChange={onProbesChange}
                  onValidChange={(part, valid) =>
                    setProbeValid((prev) => ({
                      ...prev,
                      [`${checkId}|${part}`]: valid,
                    }))
                  }
                />
              ) : null;
            }
          : undefined
      }
      renderOAuthCheckExtra={
        // OAuth runs every check as one flow, so the field shows whenever
        // the suite runs, picked or not.
        probeServer && isHttpServer(probeServer)
          ? (checkId, opened) =>
              checkId === INSUFFICIENT_SCOPE_CHECK &&
              (selection.oauth !== false || opened) ? (
                <InsufficientScopeField
                  tools={probeTools}
                  probe={probes.insufficientScopeProbe}
                  checkTitle={OAUTH_CHECK_TITLE}
                  onChange={(next) => {
                    const all = { ...probes };
                    if (next) all.insufficientScopeProbe = next;
                    else delete all.insufficientScopeProbe;
                    onProbesChange(all);
                  }}
                  onValidChange={(valid) =>
                    setProbeValid((prev) => ({
                      ...prev,
                      [INSUFFICIENT_SCOPE_CHECK]: valid,
                    }))
                  }
                />
              ) : null
          : undefined
      }
      checkInputStatus={(suite, checkId) => {
        if (suite === "protocol" && isPromptOverrideCheck(checkId)) {
          if (!probeServer || !isHttpServer(probeServer)) return undefined;
          const promptsCapability =
            probeServer?.connectionStatus === "connected"
              ? probeServer.initializationInfo?.serverCapabilities?.prompts
              : undefined;
          return promptSelectionInputStatus(
            Boolean(probes.promptOverrides?.[checkId]),
            promptsCapability,
          );
        }
        if (suite === "protocol" && protocolProbes) {
          return checkNotApplicable(suite, checkId)
            ? undefined
            : inputStatusFor(checkId);
        }
        if (suite === "apps") {
          if (checkId !== UI_TOOL_RESULT_CHECK || !probeServer) return undefined;
          return probes.uiToolResultProbe?.toolName &&
            probeValid[UI_TOOL_RESULT_CHECK] !== false
            ? "set"
            : "missing";
        }
        // With the suite off too, so an off row still says it needs a tool.
        if (suite === "tasks") {
          // Metadata belongs to the existing connection, so a 2026 pin still
          // requires an explicit tool even when a legacy task tool is listed.
          const canPickTaskTool =
            versionPin !== "2026-07-28" &&
            !probes.tasksProbe &&
            probeTools.canAutoPickTaskTool;
          if (
            canPickTaskTool &&
            !(isTasksToolCheck(checkId) && probes.tasksOverrides?.[checkId])
          )
            return undefined;
          return inputStatusFor(checkId);
        }
        return undefined;
      }}
      allowMissingDeselect={(suite, checkId) => {
        if (suite !== "protocol") return false;
        // A check's own tool left blank can still be turned off.
        const own =
          checkId === LOGGING_CAPABILITY_CHECK
            ? probes.loggingCapabilityProbe
            : checkId === STREAM_NOTIFICATIONS_CHECK
              ? probes.streamNotificationsProbe
              : checkId === SERVER_REQUESTS_CHECK
                ? probes.serverRequestsProbe
                : checkId === INPUT_REQUEST_KEYS_CHECK
                  ? probes.inputRequestKeysProbe
                  : checkId === MISSING_NAME_HEADER_ERROR_CODE_CHECK
                    ? probes.missingNameHeaderErrorCodeProbe
                    : checkId === MISSING_NAME_HEADER_STATUS_CHECK
                      ? probes.missingNameHeaderStatusProbe
                      : checkId === PARAM_HEADER_MISMATCH_REJECTED_CHECK
                        ? probes.paramHeaderMismatchRejectedProbe
                        : undefined;
        return Boolean(own && !own.toolName.trim());
      }}
      inputsSettling={inputsSettling}
      checkNotApplicable={checkNotApplicable}
    />
  );
}