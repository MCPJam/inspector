import { z } from "zod";
import { APP_LOAD_STALL_CODES } from "./app-load-stall.js";

const startupBlock = {
  startup_stage: z.enum(APP_LOAD_STALL_CODES),
  startup_trigger: z.enum(["failure", "deadline"]),
};
// A heartbeat describes the current stage. An earlier terminal can be
// repeated after auth changes, even if the first IPC message was lost.
const prior_ready = z.literal(true).optional();
const milestone = z.union([
  z.object({ outcome: z.literal("ready"), prior_ready }).strict(),
  z
    .object({
      outcome: z.enum(["blocked", "recovered"]),
      ...startupBlock,
      prior_ready,
    })
    .strict(),
]);
export type DesktopMilestone = z.infer<typeof milestone>;

// The existing trusted heartbeat is also retained in local diagnostics. Only
// this projection can contribute evidence to the initial renderer cohort.
export const startupHeartbeat = z
  .object({
    kind: z.literal("startup"),
    phase: z.literal("state"),
    stage: z.enum([...APP_LOAD_STALL_CODES, "ready"]),
    auth: z.enum(["guest", "loading", "signed_in"]),
    version: z.string().max(20),
    milestone,
  })
  .strict()
  .refine(({ stage, milestone }) => {
    if (milestone.outcome === "blocked")
      return stage !== "ready" && !milestone.prior_ready;
    return stage === "ready"
      ? !milestone.prior_ready
      : milestone.prior_ready === true;
  });

// No raw routes, status messages, persistent IDs, timestamps or open attributes.
// Derive the surface at the collector instead of trusting a client label.
export const desktopSurfaces = {
  "desktop.start": "main",
  "desktop.start.begin": "main",
  "renderer.startup": "renderer",
  "desktop.shutdown": "main",
  "renderer.load": "renderer",
  "embedded.start": "embedded",
  "embedded.connect": "embedded",
  "embedded.tools.list": "embedded",
  "embedded.tools.execute": "embedded",
  "embedded.chat": "embedded",
  "embedded.tool.begin": "embedded",
  "embedded.tool.dispatch": "embedded",
} as const;
const spanId = z
  .string()
  .length(16)
  .regex(/^[89ab][a-f0-9]{15}$/);
export const desktopOperation = z
  .object({
    trace_schema_version: z.literal(1),
    trace_id: z
      .string()
      .length(32)
      .regex(/^[a-f0-9]{12}4[a-f0-9]{3}[89ab][a-f0-9]{15}$/),
    span_id: spanId,
    parent_span_id: spanId.optional(),
    operation: z.enum([
      "desktop.start",
      "desktop.start.begin",
      "renderer.startup",
      "desktop.shutdown",
      "renderer.load",
      "embedded.start",
      "embedded.connect",
      "embedded.tools.list",
      "embedded.tools.execute",
      "embedded.chat",
      "embedded.tool.begin",
      "embedded.tool.dispatch",
    ]),
    desktop_release: z
      .string()
      .max(20)
      .regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/),
    os: z.enum(["win32", "darwin", "linux"]),
    durationMs: z.number().int().min(0).max(86400000),
    outcome: z.enum([
      "started",
      "blocked",
      "ready",
      "recovered",
      "ok",
      "failed",
      "cancelled",
      "timeout",
      "client_error",
      "server_error",
    ]),
    startup_stage: startupBlock.startup_stage.optional(),
    startup_trigger: startupBlock.startup_trigger.optional(),
    previous_drops: z.number().int().positive().max(1000000).optional(),
    retry: z.literal(1).optional(),
  })
  .strict()
  .refine((row) => row.span_id !== row.parent_span_id)
  .refine((row) => {
    const withStage = row.startup_stage !== undefined;
    const withTrigger = row.startup_trigger !== undefined;
    if (row.operation === "renderer.startup") {
      if (!row.parent_span_id) return false;
      if (row.outcome === "ready") return !withStage && !withTrigger;
      return (
        (row.outcome === "blocked" || row.outcome === "recovered") &&
        withStage &&
        withTrigger
      );
    }
    if (withStage || withTrigger) return false;
    if (row.operation === "embedded.tool.dispatch")
      return (
        row.os === "win32" &&
        !row.parent_span_id &&
        ["ok", "failed", "cancelled", "timeout"].includes(row.outcome)
      );
    if (row.operation === "embedded.tool.begin" && row.os !== "win32")
      return false;
    if (
      row.operation === "desktop.start.begin" ||
      row.operation === "embedded.tool.begin"
    )
      return (
        !row.parent_span_id && row.durationMs === 0 && row.outcome === "started"
      );
    return !["started", "ready", "blocked", "recovered"].includes(row.outcome);
  });
export const desktopBatch = z.array(desktopOperation).min(1).max(16);
export type DesktopOperation = z.infer<typeof desktopOperation>;
