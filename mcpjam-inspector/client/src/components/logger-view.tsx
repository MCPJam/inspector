import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import { track } from "@/lib/analytics";
import type { ClientAnalyticsEventName } from "@/shared/analytics-events";
import {
  AlertCircle,
  Trash2,
  Download,
} from "lucide-react";
import { JsonPreviewDetails } from "./ui/json-editor/json-fullscreen-button";
import { LogRow } from "@/components/ui/log-row";
import { LogToolbar } from "@/components/ui/log-toolbar";
import { JsonEditor } from "@/components/ui/json-editor";
import { Button } from "@mcpjam/design-system/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import { Switch } from "@mcpjam/design-system/switch";
import {
  ingestOAuthTraceLogs,
  useTrafficLogStore,
  subscribeToRpcStream,
  type UiLogEvent,
  type UiProtocol,
} from "@/stores/traffic-log-store";
import {
  describeTruncatedRpcPayload,
  isTruncatedRpcPayload,
} from "@/shared/rpc-log-truncation";
import type { LoggingLevel } from "@modelcontextprotocol/client";
import {
  isKnownProtocolVersion,
  isStatelessProtocolVersion,
} from "@mcpjam/sdk/browser";
import { setServerLoggingLevel } from "@/state/mcp-api";
import { toast } from "@/lib/toast";
import { useSharedAppState } from "@/state/app-state-context";
import type { ServerWithName } from "@/state/app-types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@mcpjam/design-system/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";
import { Filter, Settings2 } from "lucide-react";
import {
  OAUTH_DEBUGGER_HASH,
  requestOpenOAuthDebugger,
} from "@/lib/oauth/oauth-debugger-navigation";
import { cn } from "@/lib/utils";
import { HttpExchangeDetails } from "@/components/tracing/HttpExchangeDetails";
import { InlineFrameHeaders } from "@/components/tracing/InlineFrameHeaders";
import type { HttpExchangeLogEvent } from "@mcpjam/sdk/browser";
import { isWebMcpError } from "@/lib/webmcp-traffic";
import {
  describeTruncatedResourceOutput,
  isMcpResourceToolError,
  isMcpResourceToolTruncated,
} from "@/lib/mcp-resource-tool-traffic";
import { useLocalServerNameForId } from "@/hooks/use-local-server-name-for-id";

type TrafficSource =
  | "mcp-server"
  | "mcp-apps"
  | "oauth"
  | "http"
  | "webmcp"
  | "webhook"
  | "mcp-resource-tool";

interface RenderableRpcItem {
  id: string;
  serverId: string;
  serverName?: string;
  direction: string;
  method: string;
  timestamp: string;
  payload: unknown;
  source: TrafficSource;
  oauthStatus?: "pending" | "success" | "error";
  oauthRecovered?: boolean;
  protocol?: UiProtocol;
  widgetId?: string;
}

interface LoggerViewProps {
  serverIds?: string[]; // Optional filter for specific server IDs
  sinceTimestamp?: number; // Optional minimum timestamp (ms since epoch) for displayed logs
  onClose?: () => void; // Optional callback to close/hide the panel
  isLogLevelVisible?: boolean;
  isCollapsable?: boolean;
  isSearchVisible?: boolean;
}

const LOGGING_LEVELS: LoggingLevel[] = [
  "debug",
  "info",
  "notice",
  "warning",
  "error",
  "critical",
  "alert",
  "emergency",
];

type LoggingMechanism = "setLevel" | "per-request-meta" | "none";

/**
 * Client-side mirror of `MCPClientManager.getLoggingMechanism` (server/sdk)
 * — same predicate (capability + negotiated era), computed here from the
 * connection's already-fetched `initializationInfo` so the popover can
 * choose which control to render without an extra round trip. Keep this in
 * sync with the SDK helper if the era predicate ever changes.
 */
function getClientLoggingMechanism(
  server: ServerWithName,
): LoggingMechanism {
  const info = server.initializationInfo;
  if (!info?.serverCapabilities?.logging) return "none";
  // Mirror `MCPClientManager.getLoggingMechanism` (server/sdk): the modern
  // `per-request-meta` path is chosen only when the NEGOTIATED version is a
  // *known* stateless (modern-era) version. This matches the SDK's own version
  // routing, whose `isStatelessProtocolVersion` is documented to be called
  // ONLY after `isKnownProtocolVersion` — without the known-check, an
  // unrecognized/typo version would misroute to `per-request-meta` (it returns
  // true for any non-empty non-stateful string). An absent or unknown version
  // resolves to the legacy `setLevel` path, exactly as the SDK does when
  // `getProtocolEra() !== "modern"`.
  const version = info.protocolVersion;
  return version &&
    isKnownProtocolVersion(version) &&
    isStatelessProtocolVersion(version)
    ? "per-request-meta"
    : "setLevel";
}

function buildOAuthTraceIngestionKey(trace: {
  source: string;
  currentStep: string;
  steps: Array<{
    step: string;
    status: string;
    startedAt: number;
    completedAt?: number;
    recovered?: boolean;
  }>;
  httpHistory: Array<{ step: string; timestamp: number }>;
  error?: string;
}): string {
  const lastStep = trace.steps[trace.steps.length - 1];
  const lastHttpHistoryEntry = trace.httpHistory[trace.httpHistory.length - 1];
  return JSON.stringify({
    source: trace.source,
    currentStep: trace.currentStep,
    stepCount: trace.steps.length,
    lastStep,
    httpHistoryCount: trace.httpHistory.length,
    lastHttpHistoryEntry,
    error: trace.error,
  });
}

function normalizePayload(
  payload: unknown
): Record<string, unknown> | unknown[] {
  if (payload !== null && typeof payload === "object")
    return payload as Record<string, unknown>;
  return { value: payload } as Record<string, unknown>;
}

function getDisplayServerLabel(item: {
  serverId: string;
  serverName?: string;
}): string {
  return item.serverName ?? item.serverId;
}

function getDisplayServerTitle(item: {
  serverId: string;
  serverName?: string;
}): string {
  if (item.serverName && item.serverName !== item.serverId) {
    return `${item.serverName} (${item.serverId})`;
  }
  return getDisplayServerLabel(item);
}

function getOAuthDebuggerTargetServerName(
  item: Pick<RenderableRpcItem, "serverId" | "serverName">,
  servers: Record<string, ServerWithName>,
): string | undefined {
  const candidates = [
    item.serverName,
    servers[item.serverId]?.name,
    item.serverId,
  ];

  return candidates.find(
    (candidate): candidate is string =>
      typeof candidate === "string" && candidate.trim().length > 0,
  );
}

function normalizeInlineSummary(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= 96) {
    return normalized;
  }

  return `${normalized.slice(0, 93).trimEnd()}...`;
}

function getOAuthInlineSummary(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return undefined;
  }

  const data = payload as Record<string, unknown>;
  const error = typeof data.error === "string" ? data.error : undefined;
  const recoveryMessage =
    typeof data.recoveryMessage === "string" ? data.recoveryMessage : undefined;
  const message =
    typeof data.message === "string" ? data.message : undefined;
  const title = typeof data.title === "string" ? data.title : undefined;

  const preferredSummary = error ?? recoveryMessage ?? message;
  if (!preferredSummary || preferredSummary === title) {
    return undefined;
  }

  return normalizeInlineSummary(preferredSummary);
}

function DirectionLabel({
  direction,
  source,
  oauthStatus,
  oauthRecovered,
}: {
  direction: string;
  source: TrafficSource;
  oauthStatus?: "pending" | "success" | "error";
  oauthRecovered?: boolean;
}) {
  if (source === "mcp-apps") {
    const isHostToUi = direction === "HOST→UI";
    return (
      <span className="font-mono text-[10px] leading-none flex-shrink-0 text-purple-500">
        {isHostToUi ? "host → view" : "view → host"}
      </span>
    );
  }

  if (source === "oauth") {
    const className = oauthRecovered
      ? "text-indigo-600 dark:text-indigo-400"
      : oauthStatus === "error"
      ? "text-destructive"
      : oauthStatus === "pending"
      ? "text-muted-foreground"
      : "text-sky-600 dark:text-sky-400";
    const label = oauthRecovered
      ? "oauth ↺"
      : oauthStatus === "error"
      ? "oauth ✗"
      : oauthStatus === "pending"
      ? "oauth …"
      : "oauth ✓";

    return (
      <span
        className={cn(
          "font-mono text-[10px] leading-none flex-shrink-0",
          className
        )}
      >
        {label}
      </span>
    );
  }

  if (source === "http") {
    return (
      <span className="font-mono text-[10px] leading-none flex-shrink-0 text-amber-600 dark:text-amber-400">
        http
      </span>
    );
  }

  if (source === "webmcp") {
    return (
      <span className="font-mono text-[10px] leading-none flex-shrink-0 text-muted-foreground">
        {direction === "SEND" ? "webmcp →" : "← webmcp"}
      </span>
    );
  }

  if (source === "mcp-resource-tool") {
    return (
      <span className="font-mono text-[10px] leading-none flex-shrink-0 text-muted-foreground">
        {direction === "SEND" ? "resource →" : "← resource"}
      </span>
    );
  }

  if (source === "webhook") {
    // An MCP Events feed entry: always inbound, into MCPJam's inbox. The
    // method names its delivery mode (push, poll, webhook or simulation) and
    // the event type.
    return (
      <span className="font-mono text-[10px] leading-none flex-shrink-0 text-info">
        ← event
      </span>
    );
  }

  const isSend = direction === "SEND";
  return (
    <span
      className={cn(
        "font-mono text-[10px] leading-none flex-shrink-0",
        isSend
          ? "text-green-600 dark:text-green-400"
          : "text-blue-600 dark:text-blue-400"
      )}
    >
      {isSend ? "req →" : "← res"}
    </span>
  );
}

export function LoggerView({
  serverIds,
  sinceTimestamp,
  onClose,
  isLogLevelVisible = true,
  isCollapsable = true,
  isSearchVisible = true,
}: LoggerViewProps = {}) {
  const appState = useSharedAppState();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState("");
  const [serverLogLevels, setServerLogLevels] = useState<
    Record<string, LoggingLevel>
  >({});
  // Modern (per-request `_meta`) mechanism only: whether this session has
  // opted in to logging for a server. Defaults to OFF/opt-out — the level
  // select is inert until this is flipped on, matching the wire default
  // (absent `_meta` key ⇒ no `logLevel` sent).
  const [serverLogOptIn, setServerLogOptIn] = useState<
    Record<string, boolean>
  >({});
  const [sourceFilter, setSourceFilter] = useState<"all" | TrafficSource>(
    "all"
  );
  const lastIngestedOAuthTraceKeysRef = useRef<Map<string, string>>(new Map());

  // Subscribe to UI log store (includes both MCP Apps and MCP Server RPC traffic)
  const uiLogItems = useTrafficLogStore((s) => s.items);
  const mcpServerRpcItems = useTrafficLogStore((s) => s.mcpServerItems);
  const clearLogs = useTrafficLogStore((s) => s.clear);

  useEffect(() => {
    const nextKeys = new Map<string, string>();

    Object.entries(appState.servers).forEach(([serverId, server]) => {
      if (!server.lastOAuthTrace) {
        return;
      }

      const ingestionKey = buildOAuthTraceIngestionKey(server.lastOAuthTrace);
      nextKeys.set(serverId, ingestionKey);
      if (
        lastIngestedOAuthTraceKeysRef.current.get(serverId) === ingestionKey
      ) {
        return;
      }

      ingestOAuthTraceLogs({
        serverId,
        serverName: server.name,
        trace: server.lastOAuthTrace,
      });
    });

    lastIngestedOAuthTraceKeysRef.current = nextKeys;
  }, [appState.servers]);

  // Convert UI log items to renderable format
  const mcpAppsItems = useMemo<RenderableRpcItem[]>(() => {
    return uiLogItems.map((item: UiLogEvent) => ({
      id: item.id,
      serverId: item.serverId,
      serverName: item.serverName,
      direction: item.direction === "ui-to-host" ? "UI→HOST" : "HOST→UI",
      method: item.method,
      timestamp: item.timestamp,
      payload: item.message,
      source: "mcp-apps" as TrafficSource,
      protocol: item.protocol,
      widgetId: item.widgetId,
    }));
  }, [uiLogItems]);

  const serverNameForId = useLocalServerNameForId();
  // Convert MCP server RPC items to renderable format
  const mcpServerItems = useMemo<RenderableRpcItem[]>(() => {
    return mcpServerRpcItems.map((item) => ({
      id: item.id,
      serverId: item.serverId,
      // A local web client turn files its frames under the project server's
      // id; label and filter them by the server's name, as its cards do.
      serverName: item.serverName ?? serverNameForId(item.serverId),
      direction: item.direction,
      method: item.method,
      timestamp: item.timestamp,
      payload: item.payload,
      source:
        item.kind === "oauth"
          ? ("oauth" as TrafficSource)
          : item.kind === "http"
          ? ("http" as TrafficSource)
          : item.kind === "webmcp"
          ? ("webmcp" as TrafficSource)
          : item.kind === "webhook"
          ? ("webhook" as TrafficSource)
          : item.kind === "mcp-resource-tool"
          ? ("mcp-resource-tool" as TrafficSource)
          : ("mcp-server" as TrafficSource),
      oauthStatus: item.oauthStatus,
      oauthRecovered: item.oauthRecovered,
    }));
  }, [mcpServerRpcItems, serverNameForId]);

  const connectedServers = useMemo<
    Array<{ id: string; server: ServerWithName }>
  >(
    () =>
      Object.entries(appState.servers)
        .filter(([, server]) => server.connectionStatus === "connected")
        .map(([id, server]) => ({ id, server })),
    [appState.servers]
  );

  const selectableServers = useMemo(() => {
    if (!serverIds || serverIds.length === 0) return connectedServers;
    const filter = new Set(serverIds);
    return connectedServers.filter((server) => filter.has(server.id));
  }, [connectedServers, serverIds]);

  // Removed unused handleApplyLogLevel

  const toggleExpanded = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const captureLogger = useCallback(
    (event: ClientAnalyticsEventName, props?: Record<string, unknown>) => {
      track(event, { location: "logger_view", ...props });
    },
    [],
  );

  // Fire `logger_search_used` once per non-empty search session — i.e. the
  // first character typed after an empty query — so we measure usage of the
  // feature without flooding PostHog with one event per keystroke.
  const searchUsedFiredRef = useRef(false);
  useEffect(() => {
    if (searchQuery.trim() === "") {
      searchUsedFiredRef.current = false;
      return;
    }
    if (!searchUsedFiredRef.current) {
      searchUsedFiredRef.current = true;
      captureLogger("logger_search_used");
    }
  }, [searchQuery, captureLogger]);

  const clearMessages = () => {
    captureLogger("logger_cleared", { item_count: totalItemCount });
    clearLogs();
    setExpanded(new Set());
  };

  const serializeLogs = () =>
    filteredItems.map((item) => ({
      timestamp: item.timestamp,
      source: item.source,
      serverId: item.serverId,
      serverName: item.serverName,
      direction: item.direction,
      method: item.method,
      payload: item.payload,
    }));

  const copyLogs = async () => {
    captureLogger("logger_copy_clicked", { item_count: filteredItemCount });
    try {
      await navigator.clipboard.writeText(
        JSON.stringify(serializeLogs(), null, 2),
      );
      toast.success("Logs copied to clipboard");
    } catch {
      toast.error("Failed to copy logs");
    }
  };

  const downloadLogs = () => {
    captureLogger("logger_download_clicked", {
      item_count: filteredItemCount,
    });
    const json = JSON.stringify(serializeLogs(), null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `json-rpc-logs-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  // Subscribe to the singleton SSE connection for RPC traffic
  useEffect(() => {
    const unsubscribe = subscribeToRpcStream();
    return unsubscribe;
  }, []);

  // Combine and sort all items by timestamp (newest first)
  const allItems = useMemo(() => {
    const combined = [...mcpServerItems, ...mcpAppsItems];
    return combined.sort(
      (a, b) =>
        new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    );
  }, [mcpServerItems, mcpAppsItems]);

  // Precomputed, lowercased search text per item — the same four fields the
  // search used to concatenate inline (server label, method, direction, and
  // the stringified payload). Keyed by `source:id` (not bare id) because
  // mcpServerItems and mcpAppsItems generate ids independently — a hosted
  // eventId or a `${timestamp}-${random}` id could collide across the two
  // arrays and silently overwrite an entry. Memoized over `allItems`, so
  // JSON.stringify runs once per row when the log set changes, not for
  // every row on every keystroke.
  const searchIndex = useMemo(() => {
    const index = new Map<string, string>();
    for (const item of allItems) {
      index.set(
        `${item.source}:${item.id}`,
        [
          getDisplayServerLabel(item),
          item.method,
          item.direction,
          JSON.stringify(item.payload),
        ]
          .join("\n")
          .toLowerCase()
      );
    }
    return index;
  }, [allItems]);

  // Everything EXCEPT the source filter. Split out so we can tell how many
  // rows actually match the search before the source funnel removes them —
  // that count is what powers the "N matches hidden by filter" banner and
  // stops the "Server" filter from silently returning zero. The source
  // filter is a plain conjunction like the others, so pulling it out of the
  // chain does not change the final visible set.
  const itemsBeforeSourceFilter = useMemo(() => {
    let result = allItems;

    // Filter by serverIds if provided
    if (serverIds && serverIds.length > 0) {
      const serverIdSet = new Set(serverIds);
      result = result.filter(
        (item) =>
          serverIdSet.has(item.serverId) ||
          (!!item.serverName && serverIdSet.has(item.serverName))
      );
    }

    if (sinceTimestamp != null) {
      result = result.filter((item) => {
        const itemTimestamp = new Date(item.timestamp).getTime();
        return (
          Number.isFinite(itemTimestamp) && itemTimestamp >= sinceTimestamp
        );
      });
    }

    // Filter by search query
    const queryLower = searchQuery.trim().toLowerCase();
    if (queryLower) {
      result = result.filter((item) =>
        (searchIndex.get(`${item.source}:${item.id}`) ?? "").includes(
          queryLower
        )
      );
    }

    return result;
  }, [allItems, searchQuery, searchIndex, serverIds, sinceTimestamp]);

  const filteredItems = useMemo(() => {
    if (sourceFilter === "all") return itemsBeforeSourceFilter;
    return itemsBeforeSourceFilter.filter(
      (item) => item.source === sourceFilter
    );
  }, [itemsBeforeSourceFilter, sourceFilter]);

  const totalItemCount = allItems.length;
  const filteredItemCount = filteredItems.length;

  // How many rows match the search + other filters but are being removed
  // purely by the source filter. Zero when the filter is "all".
  const matchesHiddenBySourceFilter =
    itemsBeforeSourceFilter.length - filteredItemCount;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <LogToolbar
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        searchVisible={isSearchVisible}
        filteredCount={filteredItemCount}
        totalCount={totalItemCount}
        onCopy={copyLogs}
        copyDisabled={filteredItemCount === 0}
        onClose={
          onClose && isCollapsable
            ? () => {
                captureLogger("logger_collapsed");
                onClose();
              }
            : undefined
        }
        closeTitle="Hide JSON-RPC panel"
        leading={
            /* Source filter + log levels — hide on narrow panels; search + copy/clear stay */
            <div className="hidden items-center gap-1.5 @min-[340px]/logger-toolbar:flex">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="relative h-7 w-7"
                    title="Filter Source"
                  >
                    <Filter
                      className={cn(
                        "h-3.5 w-3.5",
                        sourceFilter !== "all" && "text-primary"
                      )}
                    />
                    {sourceFilter !== "all" && (
                      <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-primary" />
                    )}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuRadioGroup
                    value={sourceFilter}
                    onValueChange={(value) => {
                      const next = value as "all" | TrafficSource;
                      if (next !== sourceFilter) {
                        captureLogger("logger_source_filter_changed", {
                          from: sourceFilter,
                          to: next,
                        });
                      }
                      setSourceFilter(next);
                    }}
                  >
                    <DropdownMenuRadioItem value="all" className="text-xs">
                      All
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem
                      value="mcp-server"
                      className="text-xs"
                    >
                      Server
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="oauth" className="text-xs">
                      OAuth
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="http" className="text-xs">
                      HTTP
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="mcp-apps" className="text-xs">
                      Apps
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="webmcp" className="text-xs">
                      WebMCP
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="webhook" className="text-xs">
                      Events
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem
                      value="mcp-resource-tool"
                      className="text-xs"
                    >
                      Resources
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>

              {isLogLevelVisible && (
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      title="Log Levels"
                    >
                      <Settings2 className="h-3.5 w-3.5" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-[280px] p-3" align="end">
                    <div className="space-y-3">
                      <h4 className="mb-2 text-xs font-medium text-muted-foreground">
                        Server Log Levels
                      </h4>
                      {selectableServers.length === 0 ? (
                        <p className="text-[10px] text-muted-foreground">
                          No connected servers
                        </p>
                      ) : (
                        <div className="space-y-3">
                          {selectableServers.map(({ id, server }) => {
                            const mechanism = getClientLoggingMechanism(
                              server,
                            );
                            const level = serverLogLevels[id] || "debug";

                            const applyLevel = (
                              nextLevel: LoggingLevel | null,
                            ) => {
                              captureLogger("logger_log_level_changed", {
                                to: nextLevel ?? "opt-out",
                              });
                              setServerLoggingLevel(id, nextLevel)
                                .then((res) => {
                                  if (res?.success)
                                    toast.success(
                                      nextLevel === null
                                        ? `Opted ${id} out of logging`
                                        : `Updated ${id} to ${nextLevel}`,
                                    );
                                  else
                                    toast.error(
                                      res?.error || "Failed to update",
                                    );
                                })
                                .catch(() =>
                                  toast.error("Failed to update"),
                                );
                            };

                            const levelSelect = (
                              disabled: boolean,
                            ) => (
                              <Select
                                value={level}
                                disabled={disabled}
                                onValueChange={(val) => {
                                  const nextLevel = val as LoggingLevel;
                                  setServerLogLevels((prev) => ({
                                    ...prev,
                                    [id]: nextLevel,
                                  }));
                                  applyLevel(nextLevel);
                                }}
                              >
                                <SelectTrigger className="h-6 w-[100px] text-[10px]">
                                  <SelectValue placeholder="Level" />
                                </SelectTrigger>
                                <SelectContent>
                                  {LOGGING_LEVELS.map((l) => (
                                    <SelectItem
                                      key={l}
                                      value={l}
                                      className="text-[10px]"
                                    >
                                      {l}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            );

                            if (mechanism === "none") {
                              return (
                                <div
                                  key={id}
                                  className="flex items-center justify-between gap-2"
                                >
                                  <span
                                    className="max-w-[120px] truncate text-[11px] font-medium text-muted-foreground"
                                    title={id}
                                  >
                                    {id}
                                  </span>
                                  <span className="text-[10px] text-muted-foreground">
                                    Not supported
                                  </span>
                                </div>
                              );
                            }

                            if (mechanism === "setLevel") {
                              return (
                                <div key={id} className="space-y-0.5">
                                  <div className="flex items-center justify-between gap-2">
                                    <span
                                      className="max-w-[120px] truncate text-[11px] font-medium"
                                      title={id}
                                    >
                                      {id}
                                    </span>
                                    {levelSelect(false)}
                                  </div>
                                  <div
                                    className="text-right text-[9px] text-muted-foreground"
                                    title="logging/setLevel — SEP-2577 deprecates this mechanism in favor of the modern per-request opt-in"
                                  >
                                    Deprecated (SEP-2577)
                                  </div>
                                </div>
                              );
                            }

                            // mechanism === "per-request-meta": default is
                            // OFF/opt-out — no `_meta` key rides the wire
                            // until the switch is flipped on.
                            const optedIn = serverLogOptIn[id] ?? false;
                            return (
                              <div key={id} className="space-y-0.5">
                                <div className="flex items-center justify-between gap-2">
                                  <span
                                    className="max-w-[100px] truncate text-[11px] font-medium"
                                    title={id}
                                  >
                                    {id}
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    {levelSelect(!optedIn)}
                                    <Switch
                                      checked={optedIn}
                                      onCheckedChange={(checked) => {
                                        setServerLogOptIn((prev) => ({
                                          ...prev,
                                          [id]: checked,
                                        }));
                                        applyLevel(checked ? level : null);
                                      }}
                                      aria-label={`Toggle per-request logging for ${id}`}
                                    />
                                  </div>
                                </div>
                                <div className="text-right text-[9px] text-muted-foreground">
                                  {optedIn
                                    ? "opt-in — level sent with every request"
                                    : "opt-out (no logLevel sent)"}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </PopoverContent>
                </Popover>
              )}
            </div>
        }
        actions={
          <>
        <Button
          variant="ghost"
          size="icon"
          onClick={downloadLogs}
          disabled={filteredItemCount === 0}
          className="hidden h-7 w-7 shrink-0 @min-[300px]/logger-toolbar:inline-flex"
          title="Export logs as JSON file"
        >
          <Download className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          onClick={clearMessages}
          disabled={totalItemCount === 0}
          className="h-7 w-7 flex-shrink-0"
          title="Clear all messages"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
          </>
        }
      />

      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto">
        {searchQuery.trim() && matchesHiddenBySourceFilter > 0 && (
          <button
            type="button"
            onClick={() => {
              captureLogger("logger_source_filter_changed", {
                from: sourceFilter,
                to: "all",
              });
              setSourceFilter("all");
            }}
            className="flex w-full items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted"
            title="Clear the source filter to show these matches"
          >
            <span>
              {matchesHiddenBySourceFilter}{" "}
              {matchesHiddenBySourceFilter === 1 ? "match" : "matches"} hidden by
              the source filter
            </span>
            <span className="whitespace-nowrap font-medium text-primary">
              Clear filter
            </span>
          </button>
        )}
        {filteredItemCount === 0 ? (
          <div className="text-center py-8">
            {totalItemCount > 0 ? (
              <>
                <div className="text-xs text-muted-foreground">
                  {"No matches in this view"}
                </div>
                <div className="text-[10px] text-muted-foreground mt-1">
                  {matchesHiddenBySourceFilter > 0
                    ? "Clear the source filter to see hidden matches"
                    : searchQuery.trim()
                      ? "Try a different search term"
                      : "Adjust the active filters"}
                </div>
              </>
            ) : (
              <>
                <div className="text-xs text-muted-foreground">
                  {"No logs yet"}
                </div>
                <div className="text-[10px] text-muted-foreground mt-1">
                  {"Logs will appear here"}
                </div>
              </>
            )}
          </div>
        ) : (
          <>
            {filteredItems.map((it) => {
              const isExpanded = expanded.has(it.id);
              const isResourceTruncated =
                it.source === "mcp-resource-tool" &&
                isMcpResourceToolTruncated(it.payload);
              const notice = isExpanded
                ? isTruncatedRpcPayload(it.payload)
                  ? describeTruncatedRpcPayload(it.payload)
                  : it.source === "mcp-resource-tool"
                    ? describeTruncatedResourceOutput(it.payload)
                    : undefined
                : undefined;
              const isAppsTraffic = it.source === "mcp-apps";
              const isOAuthTraffic = it.source === "oauth";
              const isHttpExchange = it.source === "http";
              const httpExchange = isHttpExchange
                ? (it.payload as HttpExchangeLogEvent)
                : undefined;
              const oauthInlineSummary = isOAuthTraffic
                ? getOAuthInlineSummary(it.payload)
                : undefined;
              const displayMethod = oauthInlineSummary
                ? `${it.method} - ${oauthInlineSummary}`
                : it.method;

              const isError =
                it.method === "error" ||
                it.method === "csp-violation" ||
                (it.source === "webmcp" && isWebMcpError(it.payload)) ||
                (it.source === "mcp-resource-tool" &&
                  isMcpResourceToolError(it.payload)) ||
                (isOAuthTraffic && it.oauthStatus === "error") ||
                // A 4xx/5xx or a fetch that never got a response. `401` is not
                // excluded here the way the OAuth card excludes its expected
                // challenge: on the RPC endpoint a 401 IS the failure.
                (httpExchange !== undefined &&
                  (httpExchange.error !== undefined ||
                    (httpExchange.response?.status ?? 0) >= 400));

              // Left border: 2px — red for errors (incl. OAuth failures), purple for Apps,
              // transparent otherwise (OAuth success has no rail)
              const borderClass = isError
                ? "border-l-destructive"
                : isAppsTraffic
                ? "border-l-purple-500/50"
                : "border-l-transparent";

              const oauthDebuggerTargetServerName =
                isOAuthTraffic && it.oauthStatus === "error"
                  ? getOAuthDebuggerTargetServerName(it, appState.servers)
                  : undefined;
              const showOAuthDebuggerCta =
                oauthDebuggerTargetServerName !== undefined;

              return (
                <LogRow
                  key={it.id}
                  expanded={isExpanded}
                  onToggle={() => toggleExpanded(it.id)}
                  isError={isError}
                  borderClass={borderClass}
                  badge={
                    isError &&
                    !isOAuthTraffic &&
                    !isHttpExchange &&
                    it.source !== "webmcp" &&
                    it.source !== "mcp-resource-tool" ? (
                      <AlertCircle className="h-3 w-3 flex-shrink-0 text-destructive" />
                    ) : (
                      <DirectionLabel
                        direction={it.direction}
                        source={it.source}
                        oauthStatus={
                          isOAuthTraffic && isError
                            ? "error"
                            : it.oauthStatus
                        }
                        oauthRecovered={it.oauthRecovered}
                      />
                    )
                  }
                  title={displayMethod}
                  titleTooltip={displayMethod}
                  meta={
                    <>
                      {isResourceTruncated && (
                        <span className="font-mono text-[10px] leading-none text-warning flex-shrink-0">
                          truncated
                        </span>
                      )}
                      <span
                        className={cn(
                          "hidden sm:inline text-muted-foreground truncate max-w-[120px] text-[11px]",
                          showOAuthDebuggerCta &&
                            "order-4 max-sm:order-5 group-hover:order-5 group-focus-within:order-5"
                        )}
                        title={getDisplayServerTitle(it)}
                      >
                        {getDisplayServerLabel(it)}
                      </span>
                      {showOAuthDebuggerCta && (
                        <div
                          className={cn(
                            "order-5 max-sm:order-4 flex max-h-7 shrink-0 overflow-hidden transition-[max-width,opacity] duration-150 ease-out",
                            "max-w-0 opacity-0",
                            "max-sm:max-w-[min(100%,15rem)] max-sm:opacity-100",
                            "group-hover:order-4 group-focus-within:order-4",
                            "group-hover:max-w-[min(100%,15rem)] group-hover:opacity-100",
                            "group-focus-within:max-w-[min(100%,15rem)] group-focus-within:opacity-100"
                          )}
                        >
                          <Button
                            variant="secondary"
                            size="sm"
                            className="h-6 shrink-0 px-2 text-[10px] leading-none"
                            asChild
                          >
                            <a
                              href={OAUTH_DEBUGGER_HASH}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (oauthDebuggerTargetServerName) {
                                  requestOpenOAuthDebugger(
                                    oauthDebuggerTargetServerName,
                                  );
                                }
                              }}
                            >
                              Continue in OAuth Debugger
                            </a>
                          </Button>
                        </div>
                      )}
                    </>
                  }
                  timestamp={new Date(it.timestamp).toLocaleTimeString()}
                >
                  <div className="max-h-[40vh] overflow-auto">
                    {isHttpExchange ? (
                      <HttpExchangeDetails
                        exchange={it.payload as HttpExchangeLogEvent}
                        // The `Mcp-Param-*` verdicts need the call's
                        // arguments, which live on the JSON-RPC frame this
                        // exchange carried — capture stores no bodies. The
                        // dedicated HTTP row has no frame in hand, so it
                        // hands over the raw materials and lets the details
                        // component pair back to one INSIDE a memo: the
                        // reverse correlation is the expensive direction,
                        // and deriving it here would re-run it on every
                        // render of the list (each search keystroke, each
                        // log-store update) and hand a fresh object down
                        // that defeats the memo below it.
                        exchangeItem={it}
                        items={allItems}
                      />
                    ) : (
                      <div className="space-y-2">
                        {/*
                          A body over the retention cap was never kept — by
                          the server bus, by the store, or by both. Say so
                          in a sentence, then show what did survive: the
                          JSON-RPC envelope is preserved, so the frame's
                          id and method are still worth rendering.
                        */}
                        {notice && (
                          <p className="text-muted-foreground px-1 text-xs">
                            {notice}
                          </p>
                        )}
                        <JsonPreviewDetails.Provider
                          value={{
                            title: it.source === "mcp-server"
                              ? `${it.direction === "SEND" ? "Request" : "Response"} · ${it.method}`
                              : displayMethod,
                            description: `${getDisplayServerLabel(it)} · ${new Date(it.timestamp).toLocaleTimeString()}`,
                            notice,
                          }}
                        >
                          <JsonEditor
                            height="100%"
                            value={normalizePayload(it.payload)}
                            viewOnly
                            collapsible
                            defaultExpandDepth={2}
                            collapseStringsAfterLength={100}
                          />
                        </JsonPreviewDetails.Provider>
                        {/*
                          The headers this frame rode in, when they can be
                          correlated confidently. Collapsed by default: the
                          body is what a reader opened the row for, and on
                          every era before 2026-07-28 the headers carry
                          nothing they need. Absent entirely when nothing
                          matched — see `findExchangeForFrame`.
                        */}
                        {/*
                          Correlated against `allItems`, never
                          `filteredItems`: with the funnel on "Server" the
                          exchanges are filtered OUT of the list, and
                          searching the filtered view would make the
                          headers vanish under exactly the filter a reader
                          picks to look at frames.
                        */}
                        <InlineFrameHeaders frame={it} items={allItems} />
                      </div>
                    )}
                  </div>
                </LogRow>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}

export default LoggerView;
