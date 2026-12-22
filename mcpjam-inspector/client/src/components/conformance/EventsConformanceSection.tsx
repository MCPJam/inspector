import { useCallback, useMemo, useRef, useState } from "react";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Play,
  Plus,
  Square,
  Trash2,
  AlertTriangle,
  XCircle,
} from "lucide-react";
import type {
  EventsConformanceResult,
  EventsConformanceTargets,
  EventsConformanceTrigger,
} from "@mcpjam/sdk";
import type { ServerWithName } from "@/hooks/use-app-state";
import { isHostedMode } from "@/lib/apis/mode-client";
import { loadEventsCatalog } from "@/lib/apis/mcp-events-api";
import { runEventsConformanceApi } from "@/lib/apis/mcp-conformance-api";
import type { EventsConformanceInput } from "@/shared/conformance-events-input";
import type { ConformancePersistConfig } from "./PersistConformanceRun";
import {
  PersistEventsConformanceRun,
  type EventsRunPersister,
} from "./PersistEventsConformanceRun";
import {
  buildSavedEventsInput,
  extractServerDeliveryModes,
  formatOptionalJson,
  initialModesFromInput,
  MODE_LABELS,
  parseJsonObject,
  resolveCompatibleDeliveryModes,
  type DeliveryModeKey,
  type HeaderDraft,
  type ModeDraft,
  type TriggerKind,
} from "./events-conformance-draft";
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
  const [profile, setProfile] = useState<"draft" | "beta" | "chatgpt">(
    savedInput?.profile ?? "draft",
  );
  const [modes, setModes] = useState<Record<DeliveryModeKey, ModeDraft>>(() =>
    initialModesFromInput(hosted, savedInput),
  );
  const [triggerKind, setTriggerKind] = useState<TriggerKind>(
    savedInput?.trigger?.kind ?? "wait",
  );
  const [triggerToolName, setTriggerToolName] = useState(
    savedInput?.trigger?.toolName ?? "",
  );
  const [triggerToolArgsJson, setTriggerToolArgsJson] = useState(
    formatOptionalJson(savedInput?.trigger?.toolArguments),
  );
  const [triggerUrl, setTriggerUrl] = useState(savedInput?.trigger?.url ?? "");
  const [triggerUrlBodyJson, setTriggerUrlBodyJson] = useState(
    formatOptionalJson(savedInput?.trigger?.urlBody),
  );
  const [triggerHeaders, setTriggerHeaders] = useState<HeaderDraft[]>([]);
  const [publicOrigin, setPublicOrigin] = useState(
    savedInput?.publicOrigin ?? "",
  );
  const [listenPort, setListenPort] = useState(
    savedInput?.listenPort !== undefined ? String(savedInput.listenPort) : "",
  );
  const [waitForEventMs, setWaitForEventMs] = useState(
    savedInput?.waitForEventMs !== undefined
      ? String(savedInput.waitForEventMs)
      : "10000",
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
    setTriggerKind(savedInput.trigger?.kind ?? "wait");
    setTriggerToolName(savedInput.trigger?.toolName ?? "");
    setTriggerToolArgsJson(formatOptionalJson(savedInput.trigger?.toolArguments));
    setTriggerUrl(savedInput.trigger?.url ?? "");
    setTriggerUrlBodyJson(formatOptionalJson(savedInput.trigger?.urlBody));
    setPublicOrigin(savedInput.publicOrigin ?? "");
    setListenPort(
      savedInput.listenPort !== undefined ? String(savedInput.listenPort) : "",
    );
    setWaitForEventMs(
      savedInput.waitForEventMs !== undefined
        ? String(savedInput.waitForEventMs)
        : "10000",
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
        const allEvents: Array<{ delivery?: string[] }> = [];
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
        const advertised = extractServerDeliveryModes({
          events: allEvents,
          support,
        });
        setServerModes(advertised.length > 0 ? advertised : null);
      })().catch((err: unknown) => {
        // Fall back to runtime/profile modes if catalog discovery fails.
        void err;
        if (catalogLoadedForRef.current === serverName) {
          setServerModes(null);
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

  const triggerGroupCount = useMemo(() => {
    if (triggerKind === "wait" || selectedModes.length === 0) return 0;
    const keys = new Set(
      selectedModes.map(
        (mode) => JSON.stringify([
          modes[mode].eventName.trim() || null,
          modes[mode].eventName.trim() ? null : mode,
          modes[mode].argumentsJson.trim(),
        ]),
      ),
    );
    return keys.size;
  }, [modes, selectedModes, triggerKind]);

  const updateMode = (mode: DeliveryModeKey, patch: Partial<ModeDraft>) => {
    markDirty();
    setModes((prev) => ({ ...prev, [mode]: { ...prev[mode], ...patch } }));
  };

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const handleRun = useCallback(async () => {
    setError(null);
    let trigger: EventsConformanceTrigger;
    if (triggerKind === "wait") {
      trigger = { kind: "wait" };
    } else if (triggerKind === "tool") {
      if (!triggerToolName.trim()) {
        setError("Enter an MCP tool name to call.");
        return;
      }
      const parsedArgs = parseJsonObject(triggerToolArgsJson, "Tool arguments");
      if (!parsedArgs.ok) {
        setError(parsedArgs.error);
        return;
      }
      trigger = {
        kind: "tool",
        toolName: triggerToolName.trim(),
        ...(parsedArgs.value ? { arguments: parsedArgs.value } : {}),
      };
    } else {
      if (!triggerUrl.trim()) {
        setError("Enter an HTTP or HTTPS trigger URL.");
        return;
      }
      const parsedBody = parseJsonObject(triggerUrlBodyJson, "Trigger body");
      if (!parsedBody.ok) {
        setError(parsedBody.error);
        return;
      }
      const headers: Record<string, string> = {};
      for (const h of triggerHeaders) {
        if (h.key.trim()) headers[h.key.trim()] = h.value;
      }
      trigger = {
        kind: "url",
        url: triggerUrl.trim(),
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(parsedBody.value ? { body: parsedBody.value } : {}),
      };
    }

    const targets: EventsConformanceTargets = {};
    for (const mode of selectedModes) {
      const draft = modes[mode];
      const parsedArgs = parseJsonObject(
        draft.argumentsJson,
        `${MODE_LABELS[mode]} arguments`,
      );
      if (!parsedArgs.ok) {
        setError(parsedArgs.error);
        return;
      }
      targets[mode] = {
        eventName: draft.eventName.trim(),
        ...(parsedArgs.value ? { arguments: parsedArgs.value } : {}),
        trigger,
      };
    }

    const waitMs = Number(waitForEventMs);
    const parsedPort = listenPort.trim() ? Number(listenPort.trim()) : undefined;
    if (
      !hosted &&
      parsedPort !== undefined &&
      (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535)
    ) {
      setError("Local receiver port must be a whole number between 0 and 65535.");
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    onSaveInput?.(
      buildSavedEventsInput({
        profile,
        modes,
        triggerKind,
        triggerToolName,
        triggerToolArgsJson,
        triggerUrl,
        triggerUrlBodyJson,
        publicOrigin,
        parsedPort,
        waitMs,
      }),
    );
    setRunning(true);
    setResult(null);
    const persistedRunId = await (persisterRef.current?.start() ?? Promise.resolve(null));
    try {
      const response = await runEventsConformanceApi(serverName, {
        profile,
        modes: selectedModes,
        ...(Object.keys(targets).length > 0 ? { targets } : {}),
        ...(Number.isFinite(waitMs) && waitMs > 0
          ? { waitForEventMs: Math.round(waitMs) }
          : {}),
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
    hosted,
    listenPort,
    modes,
    onSaveInput,
    profile,
    publicOrigin,
    selectedModes,
    serverName,
    triggerHeaders,
    triggerKind,
    triggerToolArgsJson,
    triggerToolName,
    triggerUrl,
    triggerUrlBodyJson,
    waitForEventMs,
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
        <div className="flex items-center gap-2 min-w-0">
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
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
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

            <label className="space-y-1 text-xs">
              <span className="font-medium text-foreground">Delivery timeout (ms)</span>
              <Input
                value={waitForEventMs}
                onChange={(e) => {
                  markDirty();
                  setWaitForEventMs(e.target.value);
                }}
                className="h-8 text-xs"
              />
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
                ? "Delivery modes and event targets"
                : "Event target"}
            </div>
            {compatibleModes.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                This profile and the server share no delivery modes. Switch
                profiles or enable a mode the server supports.
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-2">
                {compatibleModes.map((mode) => {
                  const draft = modes[mode];
                  const active = !showModePicker || draft.enabled;
                  return (
                    <div
                      key={mode}
                      className="rounded-md border border-border bg-card p-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        {showModePicker ? (
                          <label className="flex items-center gap-1.5 font-medium text-card-foreground">
                            <input
                              type="checkbox"
                              checked={draft.enabled}
                              onChange={(e) =>
                                updateMode(mode, { enabled: e.target.checked })
                              }
                            />
                            {MODE_LABELS[mode]}
                          </label>
                        ) : (
                          <span
                            className="font-medium text-card-foreground"
                            data-testid="conformance-events-auto-mode"
                          >
                            {MODE_LABELS[mode]}
                          </span>
                        )}
                        {active && (
                          <>
                            <Input
                              placeholder="Event name (optional; auto-selects from catalog)"
                              value={draft.eventName}
                              onChange={(e) =>
                                updateMode(mode, { eventName: e.target.value })
                              }
                              className="h-7 flex-1 min-w-[180px] text-xs"
                            />
                            <Input
                              placeholder='Args JSON e.g. {"document_id":"doc-1"}'
                              value={draft.argumentsJson}
                              onChange={(e) =>
                                updateMode(mode, {
                                  argumentsJson: e.target.value,
                                })
                              }
                              className="h-7 flex-1 min-w-[180px] font-mono text-xs"
                            />
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="space-y-2 rounded-md border border-border bg-card p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-card-foreground">Trigger mode</span>
              <div className="flex gap-1">
                {(["wait", "tool", "url"] as const).map((kind) => (
                  <Button
                    key={kind}
                    type="button"
                    size="sm"
                    variant={triggerKind === kind ? "default" : "outline"}
                    className="h-7 px-2 text-xs"
                    onClick={() => {
                      markDirty();
                      setTriggerKind(kind);
                    }}
                  >
                    {kind === "wait"
                      ? "Wait for external event"
                      : kind === "tool"
                        ? "Call MCP tool"
                        : "HTTP POST"}
                  </Button>
                ))}
              </div>
            </div>

            {triggerKind === "wait" && (
              <p className="text-muted-foreground">
                No request is sent. Trigger the event externally while the run watches each selected mode.
              </p>
            )}

            {triggerKind === "tool" && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Input
                  placeholder="MCP tool name"
                  value={triggerToolName}
                  onChange={(e) => {
                    markDirty();
                    setTriggerToolName(e.target.value);
                  }}
                  className="h-8 text-xs"
                />
                <Input
                  placeholder='Tool arguments JSON e.g. {"name":"comment.created"}'
                  value={triggerToolArgsJson}
                  onChange={(e) => {
                    markDirty();
                    setTriggerToolArgsJson(e.target.value);
                  }}
                  className="h-8 font-mono text-xs"
                />
              </div>
            )}

            {triggerKind === "url" && (
              <div className="space-y-2">
                <Input
                  placeholder="https://example.com/trigger"
                  value={triggerUrl}
                  onChange={(e) => {
                    markDirty();
                    setTriggerUrl(e.target.value);
                  }}
                  className="h-8 text-xs"
                />
                <Input
                  placeholder='Optional JSON body e.g. {"event":"comment.created"}'
                  value={triggerUrlBodyJson}
                  onChange={(e) => {
                    markDirty();
                    setTriggerUrlBodyJson(e.target.value);
                  }}
                  className="h-8 font-mono text-xs"
                />
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">
                      Custom headers (masked, never saved)
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-xs"
                      onClick={() =>
                        setTriggerHeaders((prev) => [
                          ...prev,
                          { id: String(Date.now()), key: "", value: "" },
                        ])
                      }
                    >
                      <Plus className="mr-1 h-3 w-3" />
                      Add header
                    </Button>
                  </div>
                  {triggerHeaders.map((header) => (
                    <div key={header.id} className="flex items-center gap-1.5">
                      <Input
                        placeholder="Header name"
                        value={header.key}
                        onChange={(e) =>
                          setTriggerHeaders((prev) =>
                            prev.map((h) =>
                              h.id === header.id ? { ...h, key: e.target.value } : h,
                            ),
                          )
                        }
                        className="h-7 flex-1 text-xs"
                      />
                      <Input
                        type="password"
                        placeholder="Value"
                        value={header.value}
                        onChange={(e) =>
                          setTriggerHeaders((prev) =>
                            prev.map((h) =>
                              h.id === header.id ? { ...h, value: e.target.value } : h,
                            ),
                          )
                        }
                        className="h-7 flex-1 text-xs"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 w-7 p-0"
                        onClick={() =>
                          setTriggerHeaders((prev) =>
                            prev.filter((h) => h.id !== header.id),
                          )
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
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
              <Button type="button" size="sm" onClick={handleRun}>
                <Play className="mr-1.5 h-3.5 w-3.5" />
                Run Events conformance
              </Button>
            )}
            <span className="text-xs text-muted-foreground">
              {selectedModes.length} mode{selectedModes.length === 1 ? "" : "s"} selected
              {triggerKind === "wait"
                ? ", 0 trigger requests"
                : `, up to ${triggerGroupCount} trigger action${triggerGroupCount === 1 ? "" : "s"}`}
            </span>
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
                  Profile: <strong className="text-foreground">{result.profile}</strong>
                </span>
                {result.protocolVersion && (
                  <span>
                    Protocol:{" "}
                    <strong className="text-foreground">{result.protocolVersion}</strong>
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
