import { useCallback, useMemo, useRef, useState } from "react";
import type { Tool } from "@modelcontextprotocol/client";
import { previewEventsConformanceActions } from "@mcpjam/sdk/browser";
import type { EventsConformanceResult } from "@mcpjam/sdk";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Play,
  Square,
  XCircle,
} from "lucide-react";
import type { ServerWithName } from "@/hooks/use-app-state";
import { isHostedMode } from "@/lib/apis/mode-client";
import { loadEventsCatalog } from "@/lib/apis/mcp-events-api";
import { listTools } from "@/lib/apis/mcp-tools-api";
import { runEventsConformanceApi } from "@/lib/apis/mcp-conformance-api";
import type { EventsConformanceInput } from "@/shared/conformance-events-input";
import type { EventDescriptorView } from "@/shared/events-api";
import type { ConformancePersistConfig } from "./PersistConformanceRun";
import {
  PersistEventsConformanceRun,
  type EventsRunPersister,
} from "./PersistEventsConformanceRun";
import {
  buildEventsModeTargets,
  buildPreviewModeTargets,
  buildSavedEventsInput,
  extractServerDeliveryModes,
  initialModesFromInput,
  MODE_LABELS,
  resolveCompatibleDeliveryModes,
  type DeliveryModeKey,
  type ModeDraft,
} from "./events-conformance-draft";
import { EventsModeCheckCard } from "./EventsModeCheckCard";
import { VerdictBadge } from "./conformance-ui";

export function EventsConformanceSection({
  server,
  persist,
  savedInput,
  onSaveInput,
}: {
  server: ServerWithName;
  persist?: ConformancePersistConfig;
  savedInput?: EventsConformanceInput;
  onSaveInput?: (input: EventsConformanceInput) => void;
}) {
  const serverName = server.name;
  const hosted = isHostedMode();

  const [expanded, setExpanded] = useState(false);
  const [serverModes, setServerModes] = useState<DeliveryModeKey[] | null>(
    null,
  );
  const [catalogEvents, setCatalogEvents] = useState<EventDescriptorView[]>([]);
  const [serverTools, setServerTools] = useState<Tool[]>([]);
  const [profile, setProfile] = useState<"draft" | "beta" | "chatgpt">(
    savedInput?.profile ?? "draft",
  );
  const [modes, setModes] = useState<Record<DeliveryModeKey, ModeDraft>>(() =>
    initialModesFromInput(hosted, savedInput),
  );
  const [publicOrigin, setPublicOrigin] = useState(
    savedInput?.publicOrigin ?? "",
  );
  const [listenPort, setListenPort] = useState(
    savedInput?.listenPort !== undefined ? String(savedInput.listenPort) : "",
  );

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<EventsConformanceResult | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const persisterRef = useRef<EventsRunPersister | null>(null);
  const catalogLoadedForRef = useRef<string | null>(null);
  const hydratedFromRef = useRef<EventsConformanceInput | undefined>(savedInput);
  const dirtyRef = useRef(false);

  // If saved defaults arrive asynchronously before the user edits, hydrate once.
  if (!dirtyRef.current && savedInput && hydratedFromRef.current !== savedInput) {
    hydratedFromRef.current = savedInput;
    setProfile(savedInput.profile ?? "draft");
    setModes(initialModesFromInput(hosted, savedInput));
    setPublicOrigin(savedInput.publicOrigin ?? "");
    setListenPort(
      savedInput.listenPort !== undefined ? String(savedInput.listenPort) : "",
    );
  }

  const markDirty = () => {
    dirtyRef.current = true;
  };

  const handleToggleExpanded = () => {
    const next = !expanded;
    setExpanded(next);
    if (next && catalogLoadedForRef.current !== serverName) {
      catalogLoadedForRef.current = serverName;
      void (async () => {
        const allEvents: EventDescriptorView[] = [];
        let support: { capability?: Record<string, unknown> } | undefined;
        let cursor: string | undefined;
        const seenCursors = new Set<string>();
        for (let page = 0; page < 20; page += 1) {
          const catalog = await loadEventsCatalog(serverName, cursor);
          if (catalogLoadedForRef.current !== serverName) return;
          if (!support) support = catalog.support;
          if (Array.isArray(catalog.events)) {
            allEvents.push(...catalog.events);
          }
          if (!catalog.nextCursor || seenCursors.has(catalog.nextCursor)) {
            break;
          }
          seenCursors.add(catalog.nextCursor);
          cursor = catalog.nextCursor;
        }
        setCatalogEvents(allEvents);
        const advertised = extractServerDeliveryModes({
          events: allEvents,
          support,
        });
        setServerModes(advertised.length > 0 ? advertised : null);
      })().catch((err: unknown) => {
        // Fall back to runtime/profile modes if catalog discovery fails.
        void err;
        if (catalogLoadedForRef.current === serverName) {
          setCatalogEvents([]);
          setServerModes(null);
        }
      });

      void listTools({ serverId: serverName })
        .then((res) => {
          if (catalogLoadedForRef.current === serverName) {
            setServerTools(Array.isArray(res.tools) ? res.tools : []);
          }
        })
        .catch((err: unknown) => {
          // Tool picker falls back to a free-text input if tools/list fails.
          void err;
          if (catalogLoadedForRef.current === serverName) {
            setServerTools([]);
          }
        });
    }
  };

  const compatibleModes = useMemo(
    () =>
      resolveCompatibleDeliveryModes({
        hosted,
        profile,
        serverModes,
      }),
    [hosted, profile, serverModes],
  );

  const showModePicker = compatibleModes.length > 1;

  const selectedModes = useMemo(
    () =>
      compatibleModes.length === 1
        ? compatibleModes
        : compatibleModes.filter((mode) => modes[mode].enabled),
    [compatibleModes, modes],
  );

  const actionPreview = useMemo(() => {
    const targets = buildPreviewModeTargets({
      activeModes: selectedModes,
      modes,
      catalog: catalogEvents.length > 0 ? catalogEvents : undefined,
    });
    return previewEventsConformanceActions(
      targets,
      false,
      catalogEvents.length > 0 ? catalogEvents : undefined,
    );
  }, [catalogEvents, modes, selectedModes]);

  const updateMode = (mode: DeliveryModeKey, patch: Partial<ModeDraft>) => {
    markDirty();
    setModes((prev) => ({ ...prev, [mode]: { ...prev[mode], ...patch } }));
  };

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const handleRun = useCallback(async () => {
    setError(null);
    if (selectedModes.length === 0) {
      setError(
        "Select at least one delivery mode before starting Events conformance.",
      );
      return;
    }

    const built = buildEventsModeTargets({
      activeModes: selectedModes,
      modes,
      catalog: catalogEvents.length > 0 ? catalogEvents : undefined,
    });
    if (!built.ok) {
      setError(built.error);
      return;
    }

    const parsedPort = listenPort.trim() ? Number(listenPort.trim()) : undefined;
    if (
      !hosted &&
      parsedPort !== undefined &&
      (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535)
    ) {
      setError(
        "Local receiver port must be a whole number between 0 and 65535. Update it before starting.",
      );
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    onSaveInput?.(
      buildSavedEventsInput({
        profile,
        modes,
        publicOrigin,
        parsedPort,
      }),
    );
    setRunning(true);
    setResult(null);
    const persistedRunId = await (persisterRef.current?.start() ??
      Promise.resolve(null));
    try {
      const response = await runEventsConformanceApi(serverName, {
        profile,
        modes: selectedModes,
        targets: built.targets,
        waitForEventMs: built.maxWaitMs,
        ...(!hosted && publicOrigin.trim()
          ? { publicOrigin: publicOrigin.trim() }
          : {}),
        ...(!hosted && parsedPort !== undefined
          ? { listenPort: parsedPort }
          : {}),
        signal: controller.signal,
      });
      setResult(response.result);
      if (persistedRunId) {
        await persisterRef.current?.finish(
          persistedRunId,
          "completed",
          response.result,
          null,
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      if (persistedRunId) {
        if (controller.signal.aborted) {
          await persisterRef.current?.cancel(persistedRunId);
        } else {
          await persisterRef.current?.finish(
            persistedRunId,
            "failed",
            null,
            message,
          );
        }
      }
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  }, [
    catalogEvents,
    hosted,
    listenPort,
    modes,
    onSaveInput,
    profile,
    publicOrigin,
    selectedModes,
    serverName,
  ]);

  const badge = running ? (
    <VerdictBadge label="RUNNING" tone="neutral" spinning />
  ) : result ? (
    <VerdictBadge
      label={result.outcome.toUpperCase()}
      tone={
        result.outcome === "passed"
          ? "success"
          : result.outcome === "failed"
            ? "danger"
            : "warning"
      }
    />
  ) : (
    <VerdictBadge label="OPT-IN" tone="neutral" />
  );

  return (
    <div
      className="border-t border-border/60 py-3"
      data-testid="conformance-events-section"
    >
      {persist ? (
        <PersistEventsConformanceRun
          persist={persist}
          server={server}
          persisterRef={persisterRef}
        />
      ) : null}
      <button
        type="button"
        onClick={handleToggleExpanded}
        className="flex w-full items-center justify-between gap-3 text-left"
      >
        <div className="flex min-w-0 items-center gap-2">
          {expanded ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
          )}
          <div className="min-w-0">
            <div className="text-sm font-medium text-foreground">Events</div>
            <div className="text-xs text-muted-foreground">
              Verify real webhook, polling, and push event delivery with an isolated receiver.
            </div>
          </div>
        </div>
        {badge}
      </button>

      {expanded && (
        <div className="mt-3 space-y-4 pl-6">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span className="font-medium text-foreground">Profile</span>
              <select
                value={profile}
                onChange={(e) => {
                  markDirty();
                  setProfile(e.target.value as "draft" | "beta" | "chatgpt");
                }}
                className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground"
              >
                <option value="draft">Draft (2026-07-28)</option>
                <option value="beta">Beta</option>
                <option value="chatgpt">ChatGPT (webhook only)</option>
              </select>
            </label>

            <div className="space-y-1 text-xs">
              <span className="font-medium text-foreground">Webhook receiver</span>
              {hosted ? (
                <div className="flex h-8 items-center rounded-md border border-border bg-muted/40 px-2 text-xs text-muted-foreground">
                  Automatic isolated HTTPS inbox
                </div>
              ) : (
                <div className="flex gap-1.5">
                  <Input
                    placeholder="https://your-tunnel.example"
                    value={publicOrigin}
                    onChange={(e) => {
                      markDirty();
                      setPublicOrigin(e.target.value);
                    }}
                    className="h-8 flex-1 text-xs"
                  />
                  <Input
                    placeholder="Port"
                    value={listenPort}
                    onChange={(e) => {
                      markDirty();
                      setListenPort(e.target.value);
                    }}
                    className="h-8 w-20 text-xs"
                  />
                </div>
              )}
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium text-foreground">
              {showModePicker
                ? "Delivery checks, event targets, and triggers"
                : "Delivery check, event target, and trigger"}
            </div>
            {compatibleModes.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                This profile and the server share no delivery modes. Switch
                profiles or enable a mode the server supports.
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-2.5">
                {compatibleModes.map((mode) => (
                  <EventsModeCheckCard
                    key={mode}
                    mode={mode}
                    draft={modes[mode]}
                    showModePicker={showModePicker}
                    catalogEvents={catalogEvents}
                    serverTools={serverTools}
                    onChange={(patch) => updateMode(mode, patch)}
                  />
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              {running ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleStop}
                >
                  <Square className="mr-1.5 h-3.5 w-3.5" />
                  Stop Events run
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  onClick={handleRun}
                  disabled={selectedModes.length === 0}
                >
                  <Play className="mr-1.5 h-3.5 w-3.5" />
                  Run Events conformance
                </Button>
              )}
              <span
                className="text-xs text-muted-foreground"
                data-testid="conformance-events-trigger-preview"
              >
                {selectedModes.length} mode{selectedModes.length === 1 ? "" : "s"} selected
                {actionPreview.outgoingCallCount === 0
                  ? ", 0 trigger requests"
                  : `, ${actionPreview.outgoingCallCount} trigger action${actionPreview.outgoingCallCount === 1 ? "" : "s"}`}
              </span>
            </div>

            {actionPreview.actions.length > 0 && (
              <div
                className="flex flex-wrap gap-1.5 text-[11px] text-muted-foreground"
                data-testid="conformance-events-action-list"
              >
                {actionPreview.actions.map((action) => (
                  <span
                    key={action.groupId}
                    className="rounded border border-border/70 bg-muted/30 px-2 py-0.5"
                  >
                    {action.modes.map((m) => MODE_LABELS[m]).join(" + ")}:{" "}
                    <span className="font-mono text-foreground">
                      {action.eventName || "auto"}
                    </span>{" "}
                    — {action.label}
                  </span>
                ))}
              </div>
            )}
          </div>

          {error && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-foreground">
              {error}
            </div>
          )}

          {result && (
            <div className="space-y-2" data-testid="conformance-events-results">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>
                  Profile:{" "}
                  <strong className="text-foreground">{result.profile}</strong>
                </span>
                {result.protocolVersion && (
                  <span>
                    Protocol:{" "}
                    <strong className="text-foreground">
                      {result.protocolVersion}
                    </strong>
                  </span>
                )}
                <span>
                  {result.summary.passed} passed, {result.summary.failed} failed,{" "}
                  {result.summary.warned} warned, {result.summary.skipped} skipped
                </span>
              </div>

              {result.deliveries && Object.keys(result.deliveries).length > 0 && (
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                  {Object.values(result.deliveries).map((d) =>
                    d ? (
                      <div
                        key={`${d.mode}-${d.eventName}`}
                        className="rounded-md border border-border bg-card px-2.5 py-2 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-card-foreground">
                            {MODE_LABELS[d.mode]}
                          </span>
                          <span className="text-[11px] font-medium text-success">
                            Delivered
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-muted-foreground">
                          {d.eventName}
                          {d.eventId ? ` (${d.eventId})` : ""}
                        </div>
                      </div>
                    ) : null,
                  )}
                </div>
              )}

              <div className="divide-y divide-border/60 rounded-md border border-border">
                {result.checks.map((check) => (
                  <div
                    key={check.id}
                    className="flex items-start gap-2 px-3 py-2 text-xs"
                  >
                    {check.status === "passed" ? (
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
                    ) : check.status === "failed" ? (
                      <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
                    ) : check.status === "warned" ? (
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                    ) : (
                      <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-foreground">
                          {check.title}
                        </span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {check.id}
                        </span>
                      </div>
                      <p className="text-muted-foreground">
                        {check.skipReason ? `${check.skipReason}: ` : ""}
                        {check.message}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
