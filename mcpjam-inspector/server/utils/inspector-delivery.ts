import { createHmac, randomUUID } from "node:crypto";
import { HOSTED_MODE } from "../config.js";
import { telemetryOptedOut } from "../../shared/sentry-identity.js";
import type { DesktopOperation } from "../../shared/desktop-operation.js";

const totals = () => ({
  completed_total: 0,
  failed_total: 0,
  refused_total: 0,
});
const desktopTotals = () => ({ ...totals(), retried_total: 0 });
type Counter = keyof ReturnType<typeof totals>;

function desktopCounter(
  row: DesktopOperation,
): Counter | "retried_total" | undefined {
  // The first request can land on another replica. Report retry traffic
  // independently, even if only that copy reached the relay.
  if (row.retry === 1) return "retried_total";
  switch (row.outcome) {
    case "failed":
    case "timeout":
    case "server_error":
      return "failed_total";
    case "blocked":
      return row.startup_stage === "app_load/guest_session_refused"
        ? "refused_total"
        : "failed_total";
    case "cancelled":
    case "client_error":
      return "refused_total";
    case "started":
      return;
    case "ready":
    case "recovered":
    case "ok":
      return "completed_total";
  }
}

function httpCounter({
  event,
  statusCode,
  outcome,
}: Record<string, unknown>): Counter | undefined {
  const stream = event === "http.stream.closed";
  if (
    !stream &&
    event !== "http.request.completed" &&
    event !== "http.request.failed"
  )
    return;
  if (
    typeof statusCode !== "number" ||
    !Number.isInteger(statusCode) ||
    statusCode < 100 ||
    statusCode > 599
  )
    return;
  if (statusCode === 499 || (stream && outcome === "aborted"))
    return "refused_total";
  if (
    statusCode >= 500 ||
    statusCode === 424 ||
    (stream && outcome === "errored")
  )
    return "failed_total";
  if (stream && outcome !== "completed") return;
  return statusCode >= 400 ? "refused_total" : "completed_total";
}

// The snapshot is cumulative. Never drain on send or on acknowledgement.
// A lost response costs a time boundary, not the intervening observations.
export function createInspectorDelivery(disabled: () => boolean) {
  const production = (name?: string) =>
    name === "prod" || name === "production";
  const eligible = () =>
    HOSTED_MODE &&
    process.env.NODE_ENV === "production" &&
    production(process.env.ENVIRONMENT?.trim()) &&
    (process.env.RAILWAY_ENVIRONMENT_NAME === undefined ||
      production(process.env.RAILWAY_ENVIRONMENT_NAME)) &&
    !disabled() &&
    !telemetryOptedOut(
      process.env.DO_NOT_TRACK,
      process.env.MCPJAM_TELEMETRY_DISABLED,
    );
  const key = process.env.JAMOS_INSPECTOR_KEY;
  if (!eligible() || !key || key.length !== 64 || !/^[a-f0-9]+$/.test(key))
    return;
  const boot = randomUUID();
  const counts = {
    inspector: totals(),
    desktop_darwin: desktopTotals(),
    desktop_win32: desktopTotals(),
    desktop_linux: desktopTotals(),
  };
  function increment<C extends string>(values: Record<C, number>, counter: C) {
    if (values[counter] < Number.MAX_SAFE_INTEGER) values[counter]++;
  }

  const publish = async () => {
    const at = new Date().toISOString();
    const batch = Object.entries(counts).flatMap(([component, values]) =>
      Object.entries(values).map(([counter, value]) => {
        const payload = JSON.stringify({
          event: "inspector_delivery_v1",
          at,
          boot,
          component,
          counter,
          value,
        });
        return {
          payload,
          signature: createHmac("sha256", key).update(payload).digest("hex"),
        };
      }),
    );
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 750);
    timer.unref();
    try {
      const response = await fetch(
        "https://jamos.mcpjam.com/telemetry/inspector-v1",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          redirect: "error",
          signal: controller.signal,
          body: JSON.stringify(batch),
        },
      );
      await response.body?.cancel();
      return response.ok;
    } catch {
      // No exception details leave this transport. Retry on the next interval.
      return false;
    } finally {
      clearTimeout(timer);
    }
  };

  let active: Promise<void> | undefined;
  let unavailable = false;
  async function deliver() {
    const sent = await publish();
    if (!sent && !unavailable)
      process.stderr.write(
        "Inspector counter delivery unavailable. Check the JamOS receiver.\n",
      );
    unavailable = !sent;
  }
  let stopped = false;
  function tick() {
    if (active || !eligible()) return;
    active = deliver().finally(() => {
      active = undefined;
    });
  }
  // Establish the baseline before serving requests. JamOS measures deltas per boot.
  tick();
  const timer = setInterval(tick, 30000);
  timer.unref();
  return {
    http(row: Record<string, unknown>) {
      const counter = httpCounter(row);
      if (counter && eligible()) increment(counts.inspector, counter);
    },
    desktop(rows: DesktopOperation[]) {
      if (!eligible()) return;
      for (const row of rows) {
        const counter = desktopCounter(row);
        if (counter) increment(counts[`desktop_${row.os}`], counter);
      }
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      await active;
      if (eligible()) await deliver();
    },
  };
}
