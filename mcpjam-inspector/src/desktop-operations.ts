import { setTimeout as wait } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import {
  desktopOperation,
  startupHeartbeat,
  type DesktopMilestone,
  type DesktopOperation,
} from "../shared/desktop-operation.js";
import { observeDesktopResponses } from "../shared/desktop-response.js";
import { observeDesktopToolDispatches } from "../shared/desktop-tool-dispatch.js";
import { telemetryOptedOut } from "../shared/sentry-identity.js";

type Link = Pick<DesktopOperation, "trace_id" | "span_id">;
const queueLimit = 128;
const endpoint = "https://app.mcpjam.com/tlm/desktop-operations";

export function createDesktopOperations(
  packaged: boolean,
  release: string,
  os: string,
  onStartup?: (row: DesktopOperation) => void,
) {
  const eligible = () =>
    packaged &&
    !telemetryOptedOut(
      process.env.DO_NOT_TRACK,
      process.env.MCPJAM_TELEMETRY_DISABLED,
    );
  const pending: DesktopOperation[] = [];
  let dropped = 0;
  let resumeAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;

  function discard() {
    pending.length = 0;
    dropped = 0;
  }

  async function dispatch(batch: DesktopOperation[]) {
    for (let i = 0; i < 2; i++) {
      const pause = Math.min(60000, resumeAt - Date.now());
      if (pause > 0) await wait(pause, undefined, { ref: false });
      if (!eligible()) {
        discard();
        return;
      }
      try {
        const response = await fetch(endpoint, {
          method: "POST",
          redirect: "error",
          credentials: "omit",
          signal: AbortSignal.timeout(1500),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            i ? batch.map((row) => ({ ...row, retry: 1 })) : batch,
          ),
        });
        if (response.status === 202) return;
        if (response.status === 429) {
          // The relay supplies Retry-After in seconds. Pause later batches too.
          const seconds = Number(response.headers.get("retry-after"));
          const delay =
            Number.isFinite(seconds) && seconds > 0 ? Math.min(60, seconds) : 1;
          resumeAt =
            Date.now() +
            Math.ceil(delay * 1000) +
            Math.floor(Math.random() * 100);
        } else if (response.status !== 408 && response.status < 500) break;
      } catch {
        // Timeouts are ambiguous. Repeat the same IDs at most once.
        if (i === 0) continue;
      }
    }
    dropped += batch.reduce((n, row) => n + 1 + (row.previous_drops ?? 0), 0);
  }

  async function drain() {
    while (pending.length) {
      if (!eligible()) {
        discard();
        return;
      }
      const batch = pending.splice(0, 16);
      if (dropped) {
        batch[0].previous_drops = Math.min(dropped, 1000000);
        dropped = 0;
      }
      await dispatch(batch);
    }
  }

  function flush(): Promise<void> {
    clearTimeout(timer);
    timer = undefined;
    if (!running)
      running = drain().finally(() => {
        running = undefined;
        if (pending.length) schedule();
      });
    return running;
  }

  function schedule() {
    if (running || timer) return;
    timer = setTimeout(() => void flush(), 250);
    timer.unref();
  }

  let attemptTrace: string | undefined;

  function begin(operation: DesktopOperation["operation"], parent?: Link) {
    const start = Date.now();
    const enabled = eligible();
    let ended = false;
    const link = {
      trace_id: parent?.trace_id ?? randomUUID().replaceAll("-", ""),
      span_id: randomUUID().replaceAll("-", "").slice(-16),
    };
    function publish(
      name: DesktopOperation["operation"],
      outcome: DesktopOperation["outcome"],
      duration: number,
      milestone?: DesktopMilestone,
    ) {
      if (!eligible()) {
        discard();
        return false;
      }
      if (!enabled) return false;
      const parsed = desktopOperation.safeParse({
        ...link,
        ...(parent ? { parent_span_id: parent.span_id } : {}),
        trace_schema_version: 1,
        operation: name,
        desktop_release: release,
        os,
        outcome,
        ...(milestone && milestone.outcome !== "ready"
          ? {
              startup_stage: milestone.startup_stage,
              startup_trigger: milestone.startup_trigger,
            }
          : {}),
        durationMs: Math.min(86400000, Math.max(0, duration)),
      });
      if (!parsed.success || pending.length >= queueLimit) {
        dropped++;
        return false;
      }
      pending.push(parsed.data);
      schedule();
      if (name === "desktop.start") onStartup?.(parsed.data);
      return true;
    }
    function end(
      outcome: DesktopOperation["outcome"],
      duration = Date.now() - start,
      milestone?: DesktopMilestone,
    ) {
      if (ended) return false;
      ended = true;
      return publish(operation, outcome, duration, milestone);
    }
    function attempt() {
      if (
        operation !== "desktop.start" ||
        parent ||
        ended ||
        attemptTrace ||
        !enabled ||
        !eligible()
      )
        return;
      attemptTrace = link.trace_id;
      // Begin and terminal use the same trace and span. Distinguish the
      // marker by operation, including when deduplicating delivery retries.
      publish("desktop.start.begin", "started", 0);
      void flush();
    }
    // Same trace and span as the terminal row, so a begin without one reads as
    // an unknown outcome.
    function dispatched() {
      publish("embedded.tool.begin", "started", 0);
    }
    return { ...link, end, attempt, dispatched };
  }

  let rendererClaimed = false;
  function firstRenderer(load: Link) {
    const start = Date.now();
    // A window opened from the dock is never the primary attempt, even if
    // the original window was closed before the main process became ready.
    let settled = rendererClaimed || attemptTrace !== load.trace_id;
    if (!settled) rendererClaimed = true;
    // Keep at most the first block and first terminal until local enqueue.
    // Later heartbeats can retry a refused row without resetting its clock or
    // counting another drop while full. Dispatch owns retries after enqueue.
    function observation(progress: DesktopMilestone) {
      const duration = Date.now() - start;
      let attempted = false;
      return () => {
        if (attempted && pending.length >= queueLimit) return false;
        attempted = true;
        return begin("renderer.startup", load).end(
          progress.outcome,
          duration,
          progress,
        );
      };
    }
    let sendBlock: (() => boolean) | undefined;
    let sendTerminal: (() => boolean) | undefined;
    let blocked: Exclude<DesktopMilestone, { outcome: "ready" }> | undefined;
    return (value: unknown) => {
      if (settled) return;
      if (!eligible()) {
        settled = true;
        return;
      }
      const parsed = startupHeartbeat.safeParse(value);
      if (!parsed.success || parsed.data.version !== release) return;
      const progress = parsed.data.milestone;
      if (
        blocked &&
        (progress.outcome === "ready" ||
          progress.startup_stage !== blocked.startup_stage ||
          progress.startup_trigger !== blocked.startup_trigger)
      )
        return;
      if (progress.outcome === "blocked") {
        if (!blocked && !sendTerminal) {
          blocked = progress;
          sendBlock = observation(progress);
        }
      } else {
        sendTerminal ??= observation(progress);
      }
      if (sendBlock?.()) sendBlock = undefined;
      if (sendTerminal?.()) settled = true;
    };
  }

  function observe() {
    const stopResponses = observeDesktopResponses((operation, outcome, ms) =>
      begin(operation).end(outcome, ms),
    );
    // Windows only until the macOS owner opts in.
    const stopDispatches =
      os === "win32"
        ? observeDesktopToolDispatches((missed) => {
            if (!eligible()) {
              discard();
              return;
            }
            const call = begin("embedded.tool.dispatch");
            call.dispatched();
            dropped += missed;
            return (outcome) => void call.end(outcome);
          })
        : undefined;
    return () => {
      stopResponses();
      stopDispatches?.();
    };
  }
  return { begin, flush, observe, firstRenderer };
}
