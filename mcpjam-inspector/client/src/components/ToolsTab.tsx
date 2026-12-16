import {
  CHAT_AUTH_RECOVERY_MESSAGE,
  recordChatAuthRecoveryFailure,
  traceChatAuthRecovery,
} from "@/lib/chat-auth-recovery";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  CallToolResult,
  Tool,
} from "@modelcontextprotocol/client";
import type { ActiveElicitation } from "./tools/active-elicitation";
import { useStateWithRef } from "@/hooks/use-state-with-ref";
import { Wrench } from "lucide-react";
import { ElicitationDialog } from "./ElicitationDialog";
import { MrtrElicitationHost } from "./elicitation/MrtrElicitationHost";
import { HostedMrtrHost } from "./elicitation/HostedMrtrHost";
import { EmptyState } from "./ui/empty-state";
import { navigateApp } from "@/lib/app-navigation";
import { ThreePanelLayout } from "./ui/three-panel-layout";
import { ResultsPanel } from "./tools/ResultsPanel";
import { ToolsSidebar } from "./tools/ToolsSidebar";
import SaveRequestDialog from "./tools/SaveRequestDialog";
import { useToolPreselect } from "./tools/use-tool-preselect";
import { trackToolCallCompleted } from "@/lib/tool-call-telemetry";
import {
  applyParametersToFields as applyParamsToFields,
  buildParametersFromFields,
  generateFormFieldsFromSchema,
  type FormField as ToolFormField,
} from "@/lib/tool-form";
import {
  deleteRequest,
  duplicateRequest,
  listSavedRequests,
  saveRequest,
  updateRequestMeta,
} from "@/lib/request-storage";
import type { SavedRequest } from "@/lib/types/request-types";
import { useLogger } from "@/hooks/use-logger";
import { useTaskElicitation } from "@/hooks/use-task-elicitation";
import {
  useToolExecutionResultRecovery,
  type CompletedToolExecutionHandler,
} from "@/hooks/use-tool-execution-result-recovery";
import {
  matchesElicitationExecution,
  type ToolExecutionContext,
} from "./tools/active-elicitation";
import { trackCreatedToolTask } from "./tools/track-created-tool-task";
import {
  useToolElicitationResponse,
  type ElicitationResponseHandler,
} from "@/hooks/use-tool-elicitation-response";
import {
  executeToolApi,
  getToolElicitationStatusApi,
  listTools,
  type ToolExecutionResultResponse,
  type ToolExecutionResponse,
  type TaskOptions,
  type ServedFromCache,
} from "@/lib/apis/mcp-tools-api";
import { isHostedMode } from "@/lib/apis/mode-client";
import {
  getTaskCapabilities,
  type TasksSupport,
} from "@/lib/apis/mcp-tasks-api";
import { getTrackedTaskScope } from "@/lib/task-tracker";
import { validateToolOutput } from "@/lib/schema-utils";
import {
  driveScopeStepUpFromChallenge,
  resetScopeStepUp,
} from "@/lib/scope-step-up";
import {
  isActionableStepUpChallenge,
  parseInsufficientScopeChallenge,
} from "@/lib/apis/insufficient-scope";
import {
  claimPendingDirectScopeStepUpReplay,
  clearPendingDirectScopeStepUpReplay,
  subscribeToToolRestoreReady,
  savePendingDirectScopeStepUpReplay,
  PendingDirectReplayConflictError,
  SAVE_CALL_FOR_SIGN_IN_FAILED_MESSAGE,
  type DirectScopeStepUpReplayDescriptor,
  type PendingDirectScopeStepUpReplay,
} from "@/lib/scope-step-up-replay";
import {
  clearAuthChallengeCards,
  presentAuthChallenge,
} from "@/lib/auth-challenge-lifecycle";
import { passthroughChallengeErrorText } from "@/lib/auth-challenge-error";
import {
  AuthChallengeCards,
  authChallengeConnectMessage,
} from "./auth-challenge/AuthChallengeCard";
import type { ServerWithName } from "@/state/app-types";
import type { MCPServerConfig, TaskMode } from "@mcpjam/sdk/browser";
import { isNormalizedError } from "@mcpjam/sdk/browser";
import { WebApiError } from "@/lib/apis/web/base";
import { track } from "@/lib/analytics";
import { useQuery } from "convex/react";
import { stripConvexReservedKeys } from "@/lib/convex-args";
import { useToolQualityEnabled } from "@/hooks/useToolQualityEnabled";
import type { ConnectionStatus } from "@/state/app-types";
import type { ToolQualityInfo } from "./tools/ToolItem";
import type { McpToolResultImageRenderingPolicy } from "@/lib/client-config-v2";
import { boundedJsonByteLength } from "@/lib/webmcp/bounded-size";
import { useSurfaceAgentBridge } from "@/lib/webmcp/use-surface-agent-bridge";
import { reportPossiblyOurFailure } from "@/lib/error-reporting";

type ToolMap = Record<string, Tool>;
type FormField = ToolFormField;

/** Cap the list of tools the snapshot enumerates (names only). */
const TOOLS_SNAPSHOT_MAX_ITEMS = 30;

// Shape returned by the backend tool-quality lint query (string-named). The
// inspector renders these purely as neutral per-tool quality badges.
interface ToolQualityCodeView {
  code: string;
  label: string;
  class: string;
  detail?: Record<string, number>;
}
interface ToolQualityView {
  serverId: string;
  toolName: string;
  severity: "error" | "warn";
  codes: ToolQualityCodeView[];
}
type ToolQualityQueryResult = ToolQualityView[] | { tooLarge: true };

function formatQualityLabel(code: ToolQualityCodeView): string {
  if (!code.detail) return code.label;
  const parts = Object.entries(code.detail).map(([k, v]) => `${k}=${v}`);
  return parts.length ? `${code.label} (${parts.join(", ")})` : code.label;
}

export type DialogElicitation = {
  requestId: string;
  message: string;
  schema?: Record<string, unknown>;
  timestamp: string;
  /**
   * The era this input request came from, so the dialog can label it honestly:
   *
   * - `legacy-request` — an unsolicited server→client `elicitation/create`
   *   request (the client is answering a question the server asked mid-call).
   * - `mrtr` — a modern (2026-07-28) multi-round-trip `input_required` result:
   *   the OPERATION itself needs input before it can complete, and the client
   *   collects it and retries the original call.
   *
   * Optional/additive: surfaces that predate the distinction omit it and get
   * the neutral legacy phrasing.
   */
  origin?: "legacy-request" | "mrtr";
  /**
   * Identity of the server requesting information (MCP spec MUST: the client
   * must make it clear which server is asking). Optional and additive: local
   * surfaces that don't yet plumb it through fall back to a generic header.
   *
   * `serverId` is the immutable, locally-assigned identifier — the trusted
   * anchor. `serverName` is a server-supplied display label and is NOT trusted.
   */
  serverId?: string;
  serverName?: string;
};

interface ToolsTabProps {
  serverConfig?: MCPServerConfig;
  serverName?: string;
  /**
   * The full server entry — needed to drive a SEP-2350 runtime scope step-up
   * when a tool call returns a `403 insufficient_scope` challenge (issuer +
   * originally-requested scopes are resolved from it). Optional: surfaces that
   * don't plumb it through simply never trigger the local step-up.
   */
  server?: ServerWithName;
  serverConnectionStatus?: ConnectionStatus;
  mcpToolResultImageRendering?: McpToolResultImageRenderingPolicy;
  /**
   * Resolved host task policy for the `tools` surface. Defaults to `expose`,
   * which is what the matrix returns for an `unset` host — so a caller that
   * doesn't pass it gets exactly today's behavior.
   */
  tasksMode?: TaskMode;
}

export function ToolsTab({
  serverConfig,
  serverName,
  server,
  serverConnectionStatus,
  mcpToolResultImageRendering,
  tasksMode = "expose",
}: ToolsTabProps) {
  const logger = useLogger("ToolsTab");
  const [tools, setTools] = useState<ToolMap>({});
  // The last page arrived since the list was cleared; a failed fetch says none.
  const [toolListComplete, setToolListComplete] = useState(false);
  const formSelectionRef = useRef("");
  const [restoringInputs, setRestoringInputs] = useState<Extract<
    DirectScopeStepUpReplayDescriptor,
    { kind: "tool" }
  > | null>(null);
  // A list fetch reads these refs after its `await`, a render ahead of state.
  const [selectedTool, setSelectedTool, selectedToolRef] =
    useStateWithRef<string>("");
  const [formFields, setFormFields] = useState<FormField[]>([]);
  const [result, setResult] = useState<CallToolResult | null>(null);
  const [structuredContentValid, setStructuredContentValid] = useState<
    boolean | undefined
  >(undefined);
  const [loadingExecuteTool, setToolCallRunning, toolCallRunningRef] =
    useStateWithRef(false);
  const [fetchingTools, setFetchingTools] = useState(false);
  const [error, setError] = useState<string>("");
  const [normalizedError, setNormalizedError] = useState<
    import("@mcpjam/sdk/browser").NormalizedError | null
  >(null);
  // A failed tool LIST, kept apart from the call's own error: refreshing the
  // list must neither erase the call's error nor leave its own behind.
  const [listError, setListError] = useState<{
    message: string;
    normalized: import("@mcpjam/sdk/browser").NormalizedError | null;
  } | null>(null);
  const [responseDurationMs, setResponseDurationMs] = useState<number | null>(
    null,
  );
  // A call waiting on its elicitation still runs, as far as a refresh sees.
  const [activeElicitation, setActiveElicitation, activeElicitationRef] =
    useStateWithRef<ActiveElicitation | null>(null);
  const [elicitationExpired, setElicitationExpired] = useState(false);
  const executionGenerationRef = useRef(0);
  const elicitationStreamSignalRef = useRef<AbortSignal | null>(null);
  const loggerRef = useRef(logger);
  loggerRef.current = logger;
  const lateResultHandlerRef = useRef<CompletedToolExecutionHandler | null>(null);
  const elicitationResponseHandlerRef = useRef<ElicitationResponseHandler | null>(
    null,
  );
  const {
    pendingCount: pendingExecutionResultCount,
    trackExecution: trackExecutionResult,
    clearExecution: clearExecutionResult,
    clearAllExecutions: clearAllExecutionResults,
    retrieveAfterNotification: retrieveExecutionResultAfterNotification,
    retrievePending: retrievePendingExecutionResults,
  } = useToolExecutionResultRecovery(lateResultHandlerRef);
  const {
    loading: elicitationLoading,
    respond: handleElicitationResponse,
    resetLoading: resetElicitationLoading,
    markRecoveredTerminalResult,
  } = useToolElicitationResponse({
      activeElicitationRef,
      executionGenerationRef,
      handlerRef: elicitationResponseHandlerRef,
      clearExecution: clearExecutionResult,
      setExpired: setElicitationExpired,
      setError,
      logger,
    });

  const handleElicitationExpired = useCallback(
    ({
      executionId,
      requestId,
    }: {
      executionId: string;
      requestId: string;
    }) => {
      const current = activeElicitationRef.current;
      if (
        current?.executionId === executionId &&
        current.requestId === requestId
      ) {
        setElicitationExpired(true);
      }
    },
    [activeElicitationRef],
  );
  const checkActiveElicitation = useCallback((signal?: AbortSignal) => {
    if (signal) elicitationStreamSignalRef.current = signal;
    const activeSignal = signal ?? elicitationStreamSignalRef.current;
    if (activeSignal && !activeSignal.aborted) {
      retrievePendingExecutionResults(activeSignal);
    }
    const current = activeElicitationRef.current;
    if (!current) return;
    void getToolElicitationStatusApi(current.executionId, current.requestId)
      .then(({ pending }) => {
        const latest = activeElicitationRef.current;
        if (
          !pending &&
          latest?.executionId === current.executionId &&
          latest.requestId === current.requestId
        ) {
          setElicitationExpired(true);
        }
      })
      .catch(() => {
        loggerRef.current.warn(
          "Couldn't check the tool request status. Reconnect to retry.",
          {
            requestId: current.requestId,
          },
        );
      });
  }, [activeElicitationRef, retrievePendingExecutionResults]);
  useTaskElicitation(
    ((Boolean(activeElicitation) && !elicitationExpired) ||
      pendingExecutionResultCount > 0) &&
      !isHostedMode(),
    handleElicitationExpired,
    checkActiveElicitation,
    retrieveExecutionResultAfterNotification,
  );
  /**
   * Why a sign-in challenge did not become a Connect card (the host passes it
   * through, the server's auth method cannot sign in, "Not now", a repeat
   * after sign-in), or what a Connect click led to. Text only.
   */
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeTab, setActiveTab] = useState<"tools" | "saved">("tools");
  const [highlightedRequestId, setHighlightedRequestId] = useState<
    string | null
  >(null);
  const [lastToolName, setLastToolName] = useState<string | null>(null);
  const [savedRequests, setSavedRequests] = useState<SavedRequest[]>([]);
  const [isSaveDialogOpen, setIsSaveDialogOpen] = useState(false);
  const [editingRequestId, setEditingRequestId] = useState<string | null>(null);
  const [dialogDefaults, setDialogDefaults] = useState<{
    title: string;
    description?: string;
  }>({ title: "" });
  const [executeAsTask, setExecuteAsTask] = useState(false);
  /** Server the extension "allow task response" default was applied for. */
  const extensionTaskDefaultAppliedRef = useRef<string | undefined>(undefined);
  const [isSidebarVisible, setIsSidebarVisible] = useState(true);
  // Task capabilities from server (MCP Tasks spec 2025-11-25)
  const [taskCapabilities, setTaskCapabilities] =
    useState<TasksSupport | null>();
  // TTL for task execution (milliseconds, 0 = no expiration)
  const [taskTtl, setTaskTtl] = useState<number>(0);
  // Infinite scroll state
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const toolFetchVersionRef = useRef(0);
  const taskCapabilitiesFetchVersionRef = useRef(0);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [servedFromCache, setServedFromCache] = useState<
    ServedFromCache | undefined
  >(undefined);
  const isServerConnected =
    serverConnectionStatus === undefined ||
    serverConnectionStatus === "connected";
  const serverKey = useMemo(() => {
    if (!serverConfig) return "none";
    try {
      if ((serverConfig as any).url) {
        return `http:${(serverConfig as any).url}`;
      }
      if ((serverConfig as any).command) {
        const args = ((serverConfig as any).args || []).join(" ");
        return `stdio:${(serverConfig as any).command} ${args}`.trim();
      }
      return JSON.stringify(serverConfig);
    } catch {
      return "unknown";
    }
  }, [serverConfig]);

  // Check if the selected tool requires task execution
  // Per MCP Tasks spec: execution.taskSupport can be "required", "optional", or "forbidden"
  const selectedToolTaskSupport = useMemo(():
    "required" | "optional" | "forbidden" => {
    if (!selectedTool || !tools[selectedTool]) return "forbidden";
    const tool = tools[selectedTool];
    const execution = (tool as any).execution;

    // Check standard spec format: execution.taskSupport
    const taskSupport = execution?.taskSupport;
    if (taskSupport === "required" || taskSupport === "optional") {
      return taskSupport;
    }
    if (taskSupport === "forbidden") {
      return "forbidden";
    }

    const taskMode = execution?.task;
    if (taskMode === "always" || taskMode === "required") return "required";
    if (taskMode === "optional") return "optional";
    if (taskMode === "never" || taskMode === "forbidden") return "forbidden";

    // Per MCP spec: if execution.taskSupport is not present, treat as "forbidden"
    // Clients MUST NOT attempt to invoke the tool as a task
    return "forbidden";
  }, [selectedTool, tools]);

  // Check if server supports task-augmented tool calls (MCP Tasks spec 2025-11-25)
  // Per spec: clients MUST NOT use task augmentation if server doesn't declare capability
  const tasksWire = taskCapabilities?.wire ?? "none";
  // Deliberately reports what the SERVER supports, independent of the host
  // policy. Faking this to false under an `off` policy would let the panel
  // claim a task-capable server isn't one, which corrupts the thing a debugger
  // exists to show. The policy hides the affordance below; it does not rewrite
  // the server's capabilities.
  const serverSupportsTaskToolCalls = taskCapabilities?.toolCalls ?? false;
  // `off` removes every task affordance, including the Tools tab's own
  // per-call controls. `unset` and `expose` both keep today's behavior — the
  // matrix resolves `tools` to `expose` under `unset` precisely so this tab is
  // unchanged for hosts that never opted in.
  //
  // This HIDES A CONTROL; it does not enforce a boundary.
  // `/api/web/tools/execute` builds an ephemeral connection from the request
  // body and never sees the host config, so a crafted request can still create
  // a task. The boundary, when there is one, is server-side.
  const tasksDisabledByHost = tasksMode === "off";
  // Legacy wire + a tool that REQUIRES task execution + host said off: the
  // only spec-compliant way to run this tool is as a task, and the host has
  // disabled tasks — so executing it would either violate the tool's
  // declaration or the host policy. Disable the affordance and say why.
  // Affordance framing only, same as `tasksDisabledByHost` above: this is not
  // a security boundary (the route never sees the host config).
  const taskRequiredButTasksOff =
    tasksDisabledByHost &&
    tasksWire === "legacy" &&
    serverSupportsTaskToolCalls &&
    selectedToolTaskSupport === "required";
  // Kept for its running call's result, but it cannot run or be saved again.
  const selectedToolUnlisted =
    !!selectedTool && toolListComplete && !Object.hasOwn(tools, selectedTool);
  const selectedToolReady =
    !!selectedTool &&
    !selectedToolUnlisted &&
    restoringInputs?.toolName !== selectedTool;
  const waitingForRestoredTaskCapabilities =
    restoringInputs?.restoreOnly &&
    (restoringInputs.taskOptions !== undefined ||
      restoringInputs.allowTaskResult !== undefined) &&
    taskCapabilities == null;
  const executeDisabledReason = taskRequiredButTasksOff
    ? "This tool requires task execution, and tasks are disabled by the host configuration."
    : selectedToolUnlisted
      ? "The server no longer lists this tool. Pick another tool."
      : waitingForRestoredTaskCapabilities && taskCapabilities === null
        ? "Couldn't verify task support. Refresh to try again."
        : undefined;

  const clearSelectedTool = () => {
    formSelectionRef.current = "";
    setRestoringInputs(null);
    setSelectedTool("");
    setFormFields([]);
    setResult(null);
    setStructuredContentValid(undefined);
    setError("");
    setNormalizedError(null);
    setResponseDurationMs(null);
  };

  const resetLoadedToolState = ({
    invalidateRequests = true,
    stopLoading = true,
    clearTaskCapabilities = true,
    clearSelection = true,
    clearTools = true,
  }: {
    invalidateRequests?: boolean;
    stopLoading?: boolean;
    clearTaskCapabilities?: boolean;
    clearSelection?: boolean;
    clearTools?: boolean;
  } = {}) => {
    if (invalidateRequests) {
      toolFetchVersionRef.current += 1;
      taskCapabilitiesFetchVersionRef.current += 1;
    }
    if (stopLoading) {
      setFetchingTools(false);
      if (clearSelection) {
        setToolCallRunning(false);
        resetElicitationLoading();
      }
    }
    if (clearTools) {
      setTools({});
      setToolListComplete(false);
    }
    if (clearSelection) {
      clearSelectedTool();
      setActiveElicitation(null);
    }
    if (clearTaskCapabilities) {
      setTaskCapabilities(undefined);
    }
    setCursor(undefined);
    // SEP-2549 provenance describes the currently displayed list; once that
    // list is cleared (disconnect, server switch, or a reset before a
    // refresh) the badge must not survive to describe stale/other-server data.
    setServedFromCache(undefined);
  };

  const selectionIdentity = `${window.location.pathname.split("/").slice(0, 3).join("/")}:${serverName}:${serverKey}`;
  const selectionIdentityRef = useRef(selectionIdentity);
  selectionIdentityRef.current = selectionIdentity;
  const loadedIdentityRef = useRef(selectionIdentity);
  useEffect(() => {
    const switched = loadedIdentityRef.current !== selectionIdentity;
    loadedIdentityRef.current = selectionIdentity;
    if (switched) {
      executionGenerationRef.current += 1;
      clearAllExecutionResults();
      resetLoadedToolState();
    }
    if (!serverConfig || !serverName || !isServerConnected) {
      resetLoadedToolState({ clearSelection: switched });
      return;
    }
    void fetchTools(true);
    void fetchTaskCapabilities();
  }, [serverConfig, serverName, isServerConnected, selectionIdentity]);

  // Rollout gate (PostHog): only lint when the flag is on. Off ⇒ the snapshot
  // stays null ⇒ the query below is skipped and no badges render.
  const toolQualityEnabled = useToolQualityEnabled();

  // Live per-tool quality lint for the loaded tools. Pure backend compute over
  // a snapshot of the current tool definitions; the sidebar renders a small
  // badge per flagged tool. The snapshot carries no version (the backend owns
  // it) and no timestamp, and the tools are sorted by name — keeping the query
  // args a canonical function of the tool set (independent of load order) lets
  // the subscription dedupe across renders and incremental refetches instead of
  // churning. Convex-reserved keys ($-/_-prefixed: JSON Schema's $ref/$defs/
  // $schema, MCP _meta) are stripped so the client can serialize the args at all.
  const toolQualitySnapshot = useMemo(() => {
    if (!toolQualityEnabled || !serverName) return null;
    const toolList = Object.values(tools)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((tool) => stripConvexReservedKeys(tool));
    if (toolList.length === 0) return null;
    return { servers: [{ serverId: serverName, tools: toolList }] };
  }, [tools, serverName, toolQualityEnabled]);

  const toolQualityResult = useQuery(
    "toolPrechecks:get" as any,
    toolQualitySnapshot ? ({ snapshot: toolQualitySnapshot } as any) : "skip",
  ) as ToolQualityQueryResult | undefined;

  const toolQualityByName = useMemo(() => {
    const map = new Map<string, ToolQualityInfo>();
    if (Array.isArray(toolQualityResult)) {
      for (const view of toolQualityResult) {
        map.set(view.toolName, {
          severity: view.severity,
          labels: view.codes.map(formatQualityLabel),
        });
      }
    }
    return map;
  }, [toolQualityResult]);

  const toolNames = Object.keys(tools);
  const filteredToolNames = searchQuery.trim()
    ? toolNames.filter((name) => {
        const tool = tools[name];
        const haystack = `${name} ${tool?.description ?? ""}`.toLowerCase();
        return haystack.includes(searchQuery.trim().toLowerCase());
      })
    : toolNames;

  // IntersectionObserver for infinite scroll
  useEffect(() => {
    if (!sentinelRef.current) return;
    if (activeTab !== "tools") return; // Only observe when tools tab is active

    const element = sentinelRef.current;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[0];
      if (!entry.isIntersecting) return;
      // Presence, not truthiness: MCP 2026-07-28 `server/utilities/pagination`
      // makes `""` a valid cursor that MUST NOT be read as the end of results.
      if (cursor === undefined || fetchingTools) return;

      // Load more tools
      fetchTools();
    });

    observer.observe(element);

    return () => {
      observer.unobserve(element);
      observer.disconnect();
    };
  }, [filteredToolNames.length, activeTab, cursor, fetchingTools, selectedTool]);

  // Fetch task capabilities for the server
  const fetchTaskCapabilities = async () => {
    if (!serverName) return;
    if (!isServerConnected) return;
    const fetchVersion = ++taskCapabilitiesFetchVersionRef.current;
    try {
      const capabilities = await getTaskCapabilities(serverName);
      if (fetchVersion !== taskCapabilitiesFetchVersionRef.current) return;
      setTaskCapabilities(capabilities);
      logger.info("Task capabilities fetched", {
        serverId: serverName,
        wire: capabilities.wire,
        supportsToolCalls: capabilities.toolCalls,
        supportsList: capabilities.list,
        supportsCancel: capabilities.cancel,
      });
      // The extension is a per-request declaration, not a mode: default the
      // toggle on when the server advertises it — but only once per server, so
      // a capability refresh cannot silently re-enable a user's opt-out.
      if (
        capabilities.wire === "extension" &&
        extensionTaskDefaultAppliedRef.current !== serverName
      ) {
        extensionTaskDefaultAppliedRef.current = serverName;
        setExecuteAsTask(true);
      }
    } catch (err) {
      if (fetchVersion !== taskCapabilitiesFetchVersionRef.current) return;
      // Server may not support tasks - this is fine, just log it
      logger.debug("Could not fetch task capabilities", {
        error: err instanceof Error ? err.message : "Unknown error",
      });
      setTaskCapabilities(null);
    }
  };

  useEffect(() => {
    if (!serverConfig) return;
    setSavedRequests(listSavedRequests(serverKey));
  }, [serverConfig, serverKey]);

  useEffect(() => {
    if (
      restoringInputs?.toolName === selectedTool &&
      waitingForRestoredTaskCapabilities
    )
      return;
    if (selectedTool && tools[selectedTool]) {
      const sameTool = formSelectionRef.current === selectedTool;
      const restoredParameters =
        restoringInputs?.toolName === selectedTool
          ? restoringInputs.parameters
          : undefined;
      if (restoringInputs) setRestoringInputs(null);
      formSelectionRef.current = selectedTool;
      setFormFields((current) => {
        const fields = generateFormFieldsFromSchema(
          tools[selectedTool].inputSchema,
        );
        const parameters =
          restoredParameters ??
          (sameTool ? buildParametersFromFields(current) : undefined);
        if (!parameters) return fields;
        const skipped = new Set(
          current
            .filter((field) => field.isSet === false)
            .map((field) => field.name),
        );
        return applyParamsToFields(fields, parameters).map((field) =>
          !field.required &&
          (restoredParameters
            ? !Object.hasOwn(restoredParameters, field.name)
            : skipped.has(field.name))
            ? { ...field, isSet: false }
            : field,
        );
      });
    }
  }, [selectedTool, tools, restoringInputs, waitingForRestoredTaskCapabilities]);

  useToolPreselect({ tools, selectedTool, onSelectTool: setSelectedTool });

  useEffect(() => {
    track("tools_tab_viewed", {
      location: "tools_tab",
    });
    return () => {
      executionGenerationRef.current += 1;
    };
  }, []);

  // Clicking the sidebar's "Tools" tab returns to the tool list (the tool
  // menu): deselect any open tool, the same as the back arrow does.
  const handleChangeTab = (tab: "tools" | "saved") => {
    setActiveTab(tab);
    if (tab === "tools") {
      setSelectedTool("");
    }
  };

  const fetchTools = async (reset = false, forceRefresh = false) => {
    if (!serverName) {
      logger.warn("Cannot fetch tools: no serverId available");
      return;
    }
    if (!isServerConnected) {
      resetLoadedToolState({ clearSelection: false });
      return;
    }

    setListError(null);
    setFetchingTools(true);
    if (reset) {
      // A failed refresh keeps the list, and the selected tool's definition.
      resetLoadedToolState({
        invalidateRequests: false,
        stopLoading: false,
        clearTaskCapabilities: false,
        clearSelection: false,
        clearTools: false,
      });
    }
    const fetchVersion = ++toolFetchVersionRef.current;

    try {
      // Call to get all of the tools for server
      const data = await listTools({
        serverId: serverName,
        cursor: reset ? undefined : cursor,
        refresh: forceRefresh,
      });
      if (fetchVersion !== toolFetchVersionRef.current) return;
      const toolArray = data.tools ?? [];
      const dictionary = Object.fromEntries(
        toolArray.map((tool: Tool) => [tool.name, tool]),
      );
      setTools((prev) => (reset ? dictionary : { ...prev, ...dictionary }));
      // A tool that left a complete list is no longer selectable; a paged list
      // may hold it later, and a running call keeps it until a later refresh.
      const selected = selectedToolRef.current;
      if (
        reset &&
        typeof data.nextCursor !== "string" &&
        selected &&
        !Object.hasOwn(dictionary, selected) &&
        !toolCallRunningRef.current &&
        !activeElicitationRef.current
      ) {
        clearSelectedTool();
      }
      // The response body is untyped, so a non-string `nextCursor` is not a
      // cursor and ends the listing. A repeated cursor is NOT an ending: the
      // value is opaque, and a server may legally reissue one constant
      // token — `""` included — for every page. Paging is user-driven here, so
      // there is nothing to spin unattended.
      setCursor(
        typeof data.nextCursor === "string" ? data.nextCursor : undefined,
      );
      setToolListComplete(typeof data.nextCursor !== "string");
      // SEP-2549 provenance: only ever set on an actual hit — a non-hit
      // fetch clears any stale badge from a previous cached response.
      setServedFromCache(data.servedFromCache);
      logger.info("Tools fetched", {
        serverId: serverName,
        toolCount: toolArray.length,
      });
    } catch (err) {
      if (fetchVersion !== toolFetchVersionRef.current) return;
      const message = err instanceof Error ? err.message : "Unknown error";
      logger.error("Failed to fetch tools", { error: message });
      // Preserve the backend-attached `normalized` block when listTools
      // threw a WebApiError, but shape-validate first. Partial payloads
      // would otherwise shadow the real `error` string at render
      // (ResultsPanel prefers normalizedError over error).
      setListError({
        message,
        normalized:
          err instanceof WebApiError && isNormalizedError(err.normalized)
            ? err.normalized
            : null,
      });
    } finally {
      if (fetchVersion === toolFetchVersionRef.current) {
        setFetchingTools(false);
      }
    }
  };

  const updateFieldValue = (fieldName: string, value: unknown) => {
    setFormFields((prev) =>
      prev.map((field) =>
        field.name === fieldName ? { ...field, value } : field,
      ),
    );
  };

  const updateFieldIsSet = (fieldName: string, isSet: boolean) => {
    setFormFields((prev) =>
      prev.map((field) =>
        field.name === fieldName ? { ...field, isSet } : field,
      ),
    );
  };

  const applyParametersToFields = (params: Record<string, unknown>) => {
    setFormFields((prev) => applyParamsToFields(prev, params));
  };

  const buildParameters = (): Record<string, unknown> =>
    buildParametersFromFields(formFields, (msg, ctx) => logger.warn(msg, ctx));

  const getToolMeta = (
    toolName: string | null,
  ): Record<string, any> | undefined => {
    return toolName ? tools[toolName]?._meta : undefined;
  };

  // SEP-2350: a successful call clears the bounded step-up counter so a future
  // legitimate scope step-up starts fresh rather than inheriting a stale count
  // that would prematurely throw. Called from BOTH success paths — an immediate
  // `completed` result and a task-augmented `task_created`.
  // It also forgets this operation's mid-session sign-in attempt.
  const resetStepUpOnSuccess = (
    toolName: string,
    replay?: DirectScopeStepUpReplayDescriptor,
  ) =>
    resetScopeStepUp(
      server,
      {
        method: "tools/call",
        operation: toolName,
      },
      replay?.authAttempt,
    );

  const isReadOnlyTool = (toolName: string) =>
    (tools[toolName]?.annotations as { readOnlyHint?: unknown } | undefined)
      ?.readOnlyHint === true;

  // A mid-session sign-in challenge on this call: a Connect card, or a notice
  // saying why there is none. Presenting has no side effects; only the card's
  // Connect click signs in.
  const presentToolAuthChallenge = (
    response: ToolExecutionResponse,
    toolName: string,
    replayDescriptor: DirectScopeStepUpReplayDescriptor | undefined,
  ) => {
    const signal =
      "authChallenge" in response ? response.authChallenge : undefined;
    if (!signal || signal.source === "http_403_insufficient_scope")
      return false;
    void presentAuthChallenge({
      server,
      signal,
      surface: "tools",
      operation: { method: "tools/call", operation: toolName },
      readOnly: isReadOnlyTool(toolName),
      ...("toolSecuritySchemes" in response && response.toolSecuritySchemes
        ? { schemes: response.toolSecuritySchemes }
        : {}),
      ...(replayDescriptor?.kind === "tool"
        ? { replay: replayDescriptor }
        : {}),
    }).then((presentation) => {
      if (presentation.kind === "notice") setAuthNotice(presentation.message);
      const refusal = passthroughChallengeErrorText(presentation, signal);
      if (refusal) setError(refusal);
    });
    return true;
  };

  // `scopeAtCall` is the auth/org scope captured when the ORIGINATING
  // execution started, threaded as a plain parameter: `executeTool` passes
  // its own capture, and the elicitation resume passes the scope stored on
  // its per-execution record. A single shared ref here was a bug — a second
  // execution started while an elicitation was pending overwrote it, so the
  // resumed first execution's task was filed under the second call's scope.
  const handleExecutionResponse = (
    response: ToolExecutionResponse | ToolExecutionResultResponse,
    toolName: string,
    scopeAtCall: string | undefined,
    replayDescriptor?: DirectScopeStepUpReplayDescriptor,
    options?: {
      pendingReplay?: PendingDirectScopeStepUpReplay;
      outputSchema?: Tool["outputSchema"];
      executionGeneration?: number;
      executionContext?: ToolExecutionContext;
      recoveredTerminalResult?: boolean;
    },
  ) => {
    const isStaleExecution =
      (options?.executionGeneration !== undefined &&
        options.executionGeneration !== executionGenerationRef.current) ||
      (options?.executionContext?.serverId !== undefined &&
        options.executionContext.serverId !== serverName);
    if (isStaleExecution) {
      // executeTool already marked the call answered, so the superseded call
      // is reported here or not at all.
      trackToolCallCompleted({
        source: "tools_tab",
        toolCallId: options?.executionContext?.executionId,
        isError:
          "error" in response ||
          ("status" in response &&
            (response.status === "result_too_large" ||
              response.status === "result_unavailable")) ||
          ("result" in response &&
            response.status === "completed" &&
            response.result.isError === true),
      });
      if ("status" in response && response.status === "task_created") {
        trackCreatedToolTask(
          response,
          options?.executionContext ?? {
            executionGeneration: options?.executionGeneration ?? 0,
            serverId: serverName,
            tasksWire,
            toolName,
            scope: scopeAtCall,
          },
        );
      }
      return;
    }
    const isTerminalOrigin =
      options?.recoveredTerminalResult === true ||
      ("terminalExecutionFailure" in response &&
        response.terminalExecutionFailure === true);
    const matchesActiveElicitation = matchesElicitationExecution(
      activeElicitationRef.current,
      options?.executionContext,
    );
    if (isTerminalOrigin && matchesActiveElicitation) {
      setElicitationExpired(true);
    }
    const durationMs =
      "durationMs" in response && typeof response.durationMs === "number"
        ? response.durationMs
        : null;

    if ("result" in response && response.status === "completed") {
      const preserveTerminalElicitation =
        matchesActiveElicitation && isTerminalOrigin;
      if (!preserveTerminalElicitation && matchesActiveElicitation) {
        setActiveElicitation(null);
        setElicitationExpired(false);
      }
      setError("");
      setNormalizedError(null);
      setResponseDurationMs(durationMs);
      const callResult = response.result;
      setResult(callResult);
      trackToolCallCompleted({
        source: "tools_tab",
        isError: callResult.isError === true,
        toolCallId: options?.executionContext?.executionId,
      });

      // A result carrying a sign-in challenge is a refusal, not a success:
      // resetting the budget on it would let a server that alternates
      // challenge and refusal loop the user through sign-in.
      if (!presentToolAuthChallenge(response, toolName, replayDescriptor)) {
        resetStepUpOnSuccess(toolName, replayDescriptor);
        if (serverName)
          clearAuthChallengeCards(serverName, replayDescriptor?.authAttempt);
      }

      const rawResult = callResult as unknown as Record<string, unknown>;
      setStructuredContentValid(
        validateToolOutput(
          rawResult,
          options?.outputSchema ?? tools[toolName]?.outputSchema,
        ),
      );

      logger.info("Tool execution completed", {
        toolName,
        duration: durationMs ?? undefined,
      });
      return;
    }

    // The result never reaches the panel, which shows these two as errors, so
    // they count as failed calls.
    if ("status" in response && response.status === "result_too_large") {
      trackToolCallCompleted({
        source: "tools_tab",
        isError: true,
        toolCallId: options?.executionContext?.executionId,
      });
      setResponseDurationMs(response.durationMs);
      setNormalizedError(null);
      const maxResultMiB = Math.floor(response.maxBytes / (1024 * 1024));
      setError(
        `Couldn't keep the tool result because it exceeded the ${maxResultMiB} MiB limit. Check the original operation for its outcome.`,
      );
      return;
    }

    if ("status" in response && response.status === "result_unavailable") {
      trackToolCallCompleted({
        source: "tools_tab",
        isError: true,
        toolCallId: options?.executionContext?.executionId,
      });
      setNormalizedError(null);
      setError(
        "Couldn't retrieve the tool result. The tool may have completed; check the original operation for its outcome.",
      );
      return;
    }

    if ("status" in response && response.status === "elicitation_required") {
      const executionGeneration =
        options?.executionGeneration ??
        options?.executionContext?.executionGeneration ??
        executionGenerationRef.current;
      const executionContext = {
        ...options?.executionContext,
        executionId: response.executionId,
        requestId: response.requestId,
        executionGeneration,
        serverId: options?.executionContext?.serverId ?? serverName,
        tasksWire: options?.executionContext?.tasksWire ?? tasksWire,
        toolName,
        outputSchema:
          options?.executionContext?.outputSchema ?? tools[toolName]?.outputSchema,
        scope: scopeAtCall,
      };
      trackExecutionResult(executionContext);
      setResponseDurationMs(durationMs);
      setElicitationExpired(false);
      setActiveElicitation({
        ...executionContext,
        request: response.request,
        timestamp: response.timestamp,
      });
      checkActiveElicitation();
      return;
    }

    // Handle task creation response (MCP Tasks spec 2025-11-25)
    if ("status" in response && response.status === "task_created") {
      const { task, modelImmediateResponse } = response;
      trackToolCallCompleted({
        source: "tools_tab",
        isError: false,
        toolCallId: options?.executionContext?.executionId,
      });

      // A task-augmented tool that succeeds lands here, not in the `completed`
      // branch — reset the step-up counter on this success path too so a stale
      // count doesn't prematurely throw a later legitimate step-up.
      resetStepUpOnSuccess(toolName, replayDescriptor);

      trackCreatedToolTask(
        response,
        options?.executionContext ?? {
          executionGeneration: options?.executionGeneration ?? 0,
          serverId: serverName,
          tasksWire,
          toolName,
          scope: scopeAtCall,
        },
      );

      logger.info("Background task created", {
        toolName,
        taskId: task.taskId,
        status: task.status,
        ttl: task.ttl,
        pollInterval: task.pollInterval,
        duration: durationMs ?? undefined,
        // Per MCP Tasks spec: optional string for LLM hosts to return to model immediately
        modelImmediateResponse: modelImmediateResponse || undefined,
      });

      // Navigate to Tasks tab to monitor the task
      navigateApp("/tasks");
      return;
    }

    if ("error" in response && response.error) {
      trackToolCallCompleted({
        source: "tools_tab",
        isError: true,
        toolCallId: options?.executionContext?.executionId,
      });
      setResponseDurationMs(durationMs);
      setError(response.error as string);
      // Preserve the rich describer block when the response carried one
      // (server-side `jsonError` always populates `normalized`), but
      // shape-validate first — a partial `{}` would otherwise shadow the
      // real `error` string at render. ResultsPanel prefers
      // normalizedError over error, so an invalid block hides the API's
      // actual message and yields a generic "Unknown error" ErrorCard.
      const maybeNormalized = (response as { normalized?: unknown }).normalized;
      setNormalizedError(
        isNormalizedError(maybeNormalized) ? maybeNormalized : null,
      );

      // SEP-2350 runtime scope step-up: the tool call failed with a
      // `403 insufficient_scope`. Drive the bounded, union-scope
      // re-authorization for the local (non-hosted) surface. On `reauthorize`
      // this redirects the browser to the authorization server; `throw` /
      // `manual` leave the surfaced error in place.
      // Dedup, the actionable-challenge gate and the in-flight guard all live
      // in the shared lifecycle, which every surface now routes through.
      const challenge = parseInsufficientScopeChallenge(
        (response as { insufficientScope?: unknown }).insufficientScope,
      );
      // Each permitted redirect owns a new generation of the same call.
      let savedReplay: PendingDirectScopeStepUpReplay | undefined;
      if (
        replayDescriptor?.kind === "tool" &&
        isActionableStepUpChallenge(challenge)
      ) {
        try {
          savedReplay = savePendingDirectScopeStepUpReplay({
            previous: options?.pendingReplay,
            operation: {
              resourceUrl: String(
                (server?.config as any)?.url ?? serverName ?? "",
              ),
              method: "tools/call",
              operation: toolName,
            },
            descriptor: replayDescriptor,
          });
          traceChatAuthRecovery("direct_saved", {
            toolCallId: savedReplay.callId,
            projectId: savedReplay.projectId,
            serverName,
            phase: savedReplay.phase,
            storageOutcome: "verified",
          });
        } catch (error) {
          if (error instanceof PendingDirectReplayConflictError) {
            setError(error.message);
            setNormalizedError(null);
            return;
          }
          setError(SAVE_CALL_FOR_SIGN_IN_FAILED_MESSAGE);
          setNormalizedError(null);
          recordChatAuthRecoveryFailure("save_failed", {
            toolCallId:
              options?.pendingReplay?.callId ??
              replayDescriptor.authAttempt?.callId,
            serverName,
            storageOutcome: "failed",
          });
          return;
        }
      }
      const viewIdentity = selectionIdentity;
      driveScopeStepUpFromChallenge(
        server,
        challenge,
        {
          method: "tools/call",
          operation: toolName,
        },
        {
          directReplay: savedReplay,
          onFailure: (reason) => {
            if (reason === "failed")
              recordChatAuthRecoveryFailure("resume_failed", {
                toolCallId: savedReplay?.callId,
                projectId: savedReplay?.projectId,
                serverName,
                phase: savedReplay?.phase,
                recoveryResult: "redirect_failed",
              });
            if (selectionIdentityRef.current !== viewIdentity) return;
            setError(CHAT_AUTH_RECOVERY_MESSAGE);
            setNormalizedError(null);
          },
        },
      );

      // A 401 sign-in challenge (a 403 above is a step-up instead). The card
      // (or the notice explaining why there is none) is the whole message:
      // hosted answers a sign-in request as 403 UPSTREAM_AUTH_FAILED, which
      // the describer would render as "Forbidden: you authenticated
      // successfully" for a user who is signed out.
      if (presentToolAuthChallenge(response, toolName, replayDescriptor)) {
        setError("");
        setNormalizedError(null);
      }
    }
  };

  lateResultHandlerRef.current = (execution, response) => {
    if (
      execution.executionGeneration !== executionGenerationRef.current ||
      execution.serverId !== serverName ||
      (activeElicitationRef.current?.executionId === execution.executionId &&
        activeElicitationRef.current.requestId !== execution.requestId)
    )
      return;
    if (response.status === "completed" || response.status === "failed") {
      markRecoveredTerminalResult(execution);
    }
    handleExecutionResponse(
      response,
      execution.toolName,
      execution.scope,
      undefined,
      {
        outputSchema: execution.outputSchema,
        executionGeneration: execution.executionGeneration,
        executionContext: execution,
        recoveredTerminalResult: true,
      },
    );
  };
  elicitationResponseHandlerRef.current = (response, elicitation) =>
    handleExecutionResponse(
      response,
      elicitation.toolName,
      elicitation.scope,
      undefined,
      {
        outputSchema: elicitation.outputSchema,
        executionGeneration: elicitation.executionGeneration,
        executionContext: elicitation,
      },
    );

  const restoreReplaySelection = (
    descriptor: Extract<DirectScopeStepUpReplayDescriptor, { kind: "tool" }>,
  ) => {
    setRestoringInputs(descriptor);
    setLastToolName(descriptor.toolName);
    setSelectedTool(descriptor.toolName);
  };

  // Reads and writes both run again once sign-in completes, with no second
  // prompt: the user already asked for this call, and the client's
  // tool-approval policy still applies to it.
  const replayToolCall = (pending: PendingDirectScopeStepUpReplay) => {
    if (pending.descriptor.kind !== "tool") return;
    const descriptor = pending.descriptor;
    const executionGeneration = ++executionGenerationRef.current;
    const scopeAtReplay = getTrackedTaskScope();
    const executionContext: ToolExecutionContext = {
      executionGeneration,
      serverId: descriptor.serverName,
      tasksWire,
      toolName: descriptor.toolName,
      scope: scopeAtReplay,
      outputSchema: tools[descriptor.toolName]?.outputSchema,
    };
    traceChatAuthRecovery("direct_resume", {
      toolCallId: pending.callId,
      projectId: pending.projectId,
      serverName: descriptor.serverName,
      phase: "replaying",
    });
    const replayIdentity = selectionIdentity;
    restoreReplaySelection(descriptor);
    setToolCallRunning(true);
    setError("");
    // A throw inside handleExecutionResponse comes after it reported the call.
    let responded = false;
    void executeToolApi(
      descriptor.serverName,
      descriptor.toolName,
      descriptor.parameters,
      descriptor.taskOptions,
      descriptor.allowTaskResult,
    )
      .then((response) => {
        if (selectionIdentityRef.current !== replayIdentity) return;
        // Carry the claimed generation so a further redirect can replace it safely.
        responded = true;
        handleExecutionResponse(
          response,
          descriptor.toolName,
          scopeAtReplay,
          descriptor,
          { pendingReplay: pending, executionGeneration, executionContext },
        );
      })
      .catch((error) => {
        if (selectionIdentityRef.current !== replayIdentity) return;
        if (!responded) {
          trackToolCallCompleted({ source: "tools_tab", isError: true });
        }
        setError(
          `Authorization finished, but the tool could not be replayed safely: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      })
      .finally(() => {
        if (selectionIdentityRef.current === replayIdentity)
          setToolCallRunning(false);
        clearPendingDirectScopeStepUpReplay(pending);
        traceChatAuthRecovery("direct_cleanup", {
          toolCallId: pending.callId,
          projectId: pending.projectId,
          serverName: descriptor.serverName,
          recoveryResult: "generation_finished",
        });
      });
  };

  useEffect(() => {
    if (!serverName || !isServerConnected || !serverConfig) return;
    const resume = () => {
      const pending = claimPendingDirectScopeStepUpReplay({
        serverName,
        surface: "tools",
      });
      if (!pending) return;
      if (pending.descriptor.kind === "tool" && pending.descriptor.restoreOnly) {
        const { allowTaskResult, taskOptions } = pending.descriptor;
        extensionTaskDefaultAppliedRef.current = serverName;
        setExecuteAsTask(allowTaskResult ?? (taskOptions !== undefined));
        setTaskTtl(taskOptions?.ttl ?? 0);
        restoreReplaySelection(pending.descriptor);
        clearPendingDirectScopeStepUpReplay(pending);
        return;
      }
      replayToolCall(pending);
    };
    resume();
    return subscribeToToolRestoreReady(resume);
  }, [isServerConnected, serverName, selectionIdentity]);

  const executeTool = async () => {
    // Captured before ANY await, as a local owned by THIS execution: the
    // scope the call belongs to is the one active when the user hit Execute,
    // not the one active when the (possibly much later) task_created
    // response arrives — and a concurrent execution must not clobber it.
    const scopeAtCall = getTrackedTaskScope();
    if (!selectedTool || !selectedToolReady) {
      logger.warn("Cannot execute tool: selected tool is not ready");
      return;
    }
    // Guarded HERE, not only at the button: the global Enter keydown and
    // ParametersPanel's own Enter handler both funnel into this function.
    if (taskRequiredButTasksOff) {
      setError(
        "This tool requires task execution, and tasks are disabled by the host configuration.",
      );
      setNormalizedError(null);
      return;
    }
    if (!serverName) {
      logger.warn("Cannot execute tool: no serverId available");
      return;
    }
    if (!isServerConnected) {
      logger.warn("Cannot execute tool: server is not connected", {
        serverId: serverName,
        connectionStatus: serverConnectionStatus,
      });
      setError("Connect this server before running tools.");
      setNormalizedError(null);
      return;
    }

    const executionGeneration = ++executionGenerationRef.current;
    const executionContext: ToolExecutionContext = {
      executionGeneration,
      serverId: serverName,
      tasksWire,
      toolName: selectedTool,
      scope: scopeAtCall,
      outputSchema: tools[selectedTool]?.outputSchema,
    };
    setToolCallRunning(true);
    setError("");
    setNormalizedError(null);
    setAuthNotice(null);
    setResult(null);
    setStructuredContentValid(undefined);
    setResponseDurationMs(null);

    // Once the server answers, handleExecutionResponse reports the call; a
    // later throw in it (auth challenge, output validation) is not a second
    // call.
    let responded = false;
    try {
      const params = buildParameters();
      setLastToolName(selectedTool);

      // Pass task options if executing as background task (MCP Tasks spec 2025-11-25)
      // Use task execution only if: server supports tasks AND (user checked option OR tool requires it)
      // Per spec: clients MUST NOT use task augmentation without server capability
      // Extension wire: no ttl and no `params.task` — the client only
      // declares that a task response is acceptable and the server decides.
      const allowTaskResult =
        !tasksDisabledByHost &&
        tasksWire === "extension" &&
        serverSupportsTaskToolCalls
          ? executeAsTask
          : undefined;
      const shouldUseTask =
        !tasksDisabledByHost &&
        tasksWire === "legacy" &&
        serverSupportsTaskToolCalls &&
        (selectedToolTaskSupport !== "forbidden" ||
          !Object.hasOwn(tools, selectedTool)) &&
        (executeAsTask || selectedToolTaskSupport === "required");
      // Per MCP spec: ttl is optional. Only include if user specified a non-zero value.
      // 0 could be misinterpreted by servers, so we use undefined to let server decide.
      const taskOptions: TaskOptions | undefined = shouldUseTask
        ? { ttl: taskTtl > 0 ? taskTtl : undefined }
        : undefined;

      const response = await executeToolApi(
        serverName,
        selectedTool,
        params,
        taskOptions,
        allowTaskResult,
      );
      responded = true;
      handleExecutionResponse(response, selectedTool, scopeAtCall, {
        kind: "tool",
        surface: "tools",
        serverName,
        toolName: selectedTool,
        parameters: params,
        ...(taskOptions ? { taskOptions } : {}),
        ...(allowTaskResult !== undefined ? { allowTaskResult } : {}),
      }, { executionGeneration, executionContext });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      logger.error("Tool execution network error", {
        toolName: selectedTool,
        error: message,
      });
      // The console line was the only trace this left. Gated and
      // origin-filtered: a tool call failing because the user's server is down
      // is not ours to hear about.
      reportPossiblyOurFailure(err, {
        source: "tools_tab_execute",
        extra: { toolName: selectedTool },
      });
      if (!responded) {
        trackToolCallCompleted({ source: "tools_tab", isError: true });
      }
      if (executionGenerationRef.current === executionGeneration) {
        setError(message);
      }
    } finally {
      if (executionGenerationRef.current === executionGeneration) {
        setToolCallRunning(false);
      }
    }
  };

  // Handle Enter key to execute tool globally
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Check if Enter is pressed (not Shift+Enter)
      if (
        e.key === "Enter" &&
        !e.shiftKey &&
        selectedTool &&
        selectedToolReady &&
        isServerConnected &&
        !loadingExecuteTool
      ) {
        // Don't trigger if user is typing in an input, textarea, or contenteditable
        const target = e.target as HTMLElement;
        const tagName = target.tagName;
        const isEditable = target.isContentEditable;

        if (
          tagName === "INPUT" ||
          tagName === "TEXTAREA" ||
          isEditable ||
          (typeof target.closest === "function" &&
            target.closest('[role="dialog"]'))
        ) {
          return;
        }

        e.preventDefault();
        executeTool();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [executeTool]);

  const handleSaveCurrent = () => {
    if (!selectedTool) return;
    setEditingRequestId(null);
    setDialogDefaults({ title: selectedTool, description: "" });
    setIsSaveDialogOpen(true);
  };

  const handleLoadRequest = (req: SavedRequest) => {
    setSelectedTool(req.toolName);
    setTimeout(() => applyParametersToFields(req.parameters), 50);
  };

  const handleDeleteRequest = (id: string) => {
    deleteRequest(serverKey, id);
    setSavedRequests(listSavedRequests(serverKey));
  };

  const handleDuplicateRequest = (req: SavedRequest) => {
    const duplicated = duplicateRequest(serverKey, req.id);
    setSavedRequests(listSavedRequests(serverKey));
    if (duplicated?.id) {
      setHighlightedRequestId(duplicated.id);
      setTimeout(() => setHighlightedRequestId(null), 2000);
    }
  };

  const handleRenameRequest = (req: SavedRequest) => {
    setEditingRequestId(req.id);
    setDialogDefaults({ title: req.title, description: req.description });
    setIsSaveDialogOpen(true);
  };

  const handleToolRefresh = () => {
    // Explicit user "Refresh" click ⇒ cacheMode: "refresh" server-side, so it
    // always re-fetches even if a still-fresh cached entry exists.
    void fetchTools(true, true);
    if (waitingForRestoredTaskCapabilities && taskCapabilities === null) {
      void fetchTaskCapabilities();
    }
  };

  const filteredSavedRequests = searchQuery.trim()
    ? savedRequests.filter((tool) => {
        const haystack = `${tool.title} ${
          tool.description ?? ""
        }`.toLowerCase();
        return haystack.includes(searchQuery.trim().toLowerCase());
      })
    : savedRequests;

  const dialogElicitation: DialogElicitation | null = activeElicitation
    ? {
        requestId: activeElicitation.requestId,
        message: activeElicitation.request.message,
        schema: (activeElicitation.request as any).requestedSchema as
          Record<string, unknown> | undefined,
        timestamp: activeElicitation.timestamp,
        // This surface's `/execute` bridge answers a legacy server→client
        // `elicitation/create`; modern `input_required` input is collected by
        // `MrtrElicitationHost` below (era-labeled `mrtr`).
        origin: "legacy-request",
      }
    : null;

  // Agent bridge: SNAPSHOT-ONLY. Tool EXECUTION is already covered by the
  // global ui_execute_tool, so this surface adds no tool of its own — a
  // ui_run_server_tool would just duplicate it (the plan drops it). It registers
  // only a redacted snapshot so the agent can OBSERVE this screen. Must run
  // before any early return (rules of hooks). Redacted STATE, not payloads: the
  // selected server, the tool NAMES (bounded), the current selection + its
  // parameter FIELD NAMES (never the values), and whether a result exists
  // (presence/size only, never the content).
  useSurfaceAgentBridge({
    surfaceId: "tools",
    snapshot: () => {
      // Bounded: never fully serialize a huge tool result just to size it.
      const { bytes: lastResultBytes, truncated: lastResultTruncated } = result
        ? boundedJsonByteLength(result)
        : { bytes: 0, truncated: false };
      const names = Object.keys(tools);
      return {
        selectedServer: serverName ?? null,
        connected: isServerConnected,
        activeTab,
        toolCount: names.length,
        tools: names.slice(0, TOOLS_SNAPSHOT_MAX_ITEMS),
        selectedTool: selectedTool || null,
        selectedToolParameterNames: formFields.map((f) => f.name),
        savedRequestCount: savedRequests.length,
        lastToolName: lastToolName ?? null,
        lastResult: {
          present: Boolean(result),
          approxSizeBytes: lastResultBytes,
          ...(lastResultTruncated ? { approxSizeCapped: true } : {}),
        },
      };
    },
  });

  if (!serverConfig) {
    return (
      <EmptyState
        icon={Wrench}
        title="No Server Selected"
        description="Connect to an MCP server to explore and test its available tools."
      />
    );
  }

  const sidebarContent = (
    <ToolsSidebar
      activeTab={activeTab}
      onChangeTab={handleChangeTab}
      tools={tools}
      toolQuality={toolQualityByName}
      toolNames={toolNames}
      filteredToolNames={filteredToolNames}
      selectedToolName={selectedTool}
      fetchingTools={fetchingTools}
      searchQuery={searchQuery}
      onSearchQueryChange={setSearchQuery}
      onRefresh={handleToolRefresh}
      servedFromCache={servedFromCache}
      onSelectTool={setSelectedTool}
      savedRequests={filteredSavedRequests}
      highlightedRequestId={highlightedRequestId}
      onLoadRequest={handleLoadRequest}
      onRenameRequest={handleRenameRequest}
      onDuplicateRequest={handleDuplicateRequest}
      onDeleteRequest={handleDeleteRequest}
      displayedToolCount={toolNames.length}
      sentinelRef={sentinelRef}
      loadingMore={fetchingTools}
      cursor={cursor}
      serverConnected={isServerConnected}
      formFields={formFields}
      onFieldChange={updateFieldValue}
      onToggleField={updateFieldIsSet}
      loading={loadingExecuteTool}
      waitingOnElicitation={!!activeElicitation}
      onExecute={executeTool}
      onSave={selectedToolReady ? handleSaveCurrent : undefined}
      executeAsTask={
        serverSupportsTaskToolCalls &&
        (tasksWire === "extension" || selectedToolTaskSupport !== "forbidden")
          ? executeAsTask
          : undefined
      }
      onExecuteAsTaskChange={
        serverSupportsTaskToolCalls &&
        (tasksWire === "extension" || selectedToolTaskSupport !== "forbidden")
          ? setExecuteAsTask
          : undefined
      }
      taskRequired={
        !tasksDisabledByHost &&
        tasksWire === "legacy" &&
        serverSupportsTaskToolCalls &&
        selectedToolTaskSupport === "required"
      }
      taskTtl={taskTtl}
      taskWire={tasksWire}
      tasksDisabledByHost={tasksDisabledByHost}
      executeDisabled={taskRequiredButTasksOff || !selectedToolReady}
      executeDisabledReason={executeDisabledReason}
      onTaskTtlChange={tasksWire === "extension" ? undefined : setTaskTtl}
      serverSupportsTaskToolCalls={serverSupportsTaskToolCalls}
      onClose={() => setIsSidebarVisible(false)}
    />
  );

  const authChallengeContent =
    authNotice || server ? (
      <div className="space-y-2 px-4 pt-4 empty:hidden">
        <AuthChallengeCards
          surface="tools"
          server={server}
          onResult={(connectResult) => {
            const message = authChallengeConnectMessage(connectResult);
            if (message) setAuthNotice(message);
          }}
        />
        {authNotice ? (
          <p
            className="text-xs text-muted-foreground"
            data-testid="auth-challenge-notice"
          >
            {authNotice}
          </p>
        ) : null}
      </div>
    ) : null;

  const centerContent = selectedTool ? (
    <div className="flex h-full flex-col">
      {authChallengeContent}
      <div className="min-h-0 flex-1">
        <ResultsPanel
          error={error || listError?.message || ""}
          normalizedError={
            error ? normalizedError : (listError?.normalized ?? null)
          }
          result={result}
          structuredContentValid={structuredContentValid}
          toolMeta={getToolMeta(lastToolName)}
          responseDurationMs={responseDurationMs}
          serverName={serverName}
          mcpToolResultImageRendering={mcpToolResultImageRendering}
        />
      </div>
    </div>
  ) : (
    <div className="h-full flex items-center justify-center">
      <div className="text-center">
        <div className="w-12 h-12 bg-muted rounded-full flex items-center justify-center mx-auto mb-3">
          <Wrench className="h-5 w-5 text-muted-foreground" />
        </div>
        <p className="text-xs font-semibold text-foreground mb-1">
          No selection
        </p>
        <p className="text-xs text-muted-foreground font-medium">
          Choose a tool from the left to configure parameters
        </p>
      </div>
    </div>
  );

  return (
    <>
      <ThreePanelLayout
        id="tools"
        mobileNavigation={{ selectionKey: selectedTool }}
        sidebar={sidebarContent}
        content={centerContent}
        sidebarVisible={isSidebarVisible}
        onSidebarVisibilityChange={setIsSidebarVisible}
        sidebarTooltip="Show tools sidebar"
        serverName={serverName}
      />

      <ElicitationDialog
        elicitationRequest={dialogElicitation}
        onResponse={async (action, parameters) => {
          if (elicitationExpired) {
            if (action === "cancel") {
              resetElicitationLoading(activeElicitationRef.current?.requestId);
              setActiveElicitation(null);
              setElicitationExpired(false);
            }
            return;
          }
          await handleElicitationResponse(action, parameters);
        }}
        loading={elicitationLoading}
        expired={elicitationExpired}
      />

      {/* Modern MRTR (`input_required`) input rail. When the running tool
          returns an `input_required` result, the SDK driver collects rounds
          through this shared dialog and retries the original call. */}
      <MrtrElicitationHost />
      <HostedMrtrHost />

      <SaveRequestDialog
        open={isSaveDialogOpen}
        defaultTitle={dialogDefaults.title}
        defaultDescription={dialogDefaults.description}
        onCancel={() => setIsSaveDialogOpen(false)}
        onSave={({ title, description }) => {
          if (editingRequestId) {
            updateRequestMeta(serverKey, editingRequestId, {
              title,
              description,
            });
            setSavedRequests(listSavedRequests(serverKey));
            setEditingRequestId(null);
            setIsSaveDialogOpen(false);
            setActiveTab("saved");
            setHighlightedRequestId(editingRequestId);
            setTimeout(() => setHighlightedRequestId(null), 2000);
            return;
          }

          if (!selectedToolReady) {
            setIsSaveDialogOpen(false);
            return;
          }
          const params = buildParameters();
          const newRequest = saveRequest(serverKey, {
            title,
            description,
            toolName: selectedTool,
            parameters: params,
          });
          setSavedRequests(listSavedRequests(serverKey));
          setIsSaveDialogOpen(false);
          setActiveTab("saved");
          if (newRequest?.id) {
            setHighlightedRequestId(newRequest.id);
            setTimeout(() => setHighlightedRequestId(null), 2000);
          }
        }}
      />
    </>
  );
}
