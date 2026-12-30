import { z } from "zod";

// No raw routes, status messages, persistent IDs, timestamps or open attributes.
// Derive the surface at the collector instead of trusting a client label.
export const desktopSurfaces = {
  "desktop.start": "main",
  "desktop.shutdown": "main",
  "renderer.load": "renderer",
  "embedded.start": "embedded",
  "embedded.connect": "embedded",
  "embedded.tools.list": "embedded",
  "embedded.tools.execute": "embedded",
  "embedded.chat": "embedded",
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
      "desktop.shutdown",
      "renderer.load",
      "embedded.start",
      "embedded.connect",
      "embedded.tools.list",
      "embedded.tools.execute",
      "embedded.chat",
    ]),
    desktop_release: z
      .string()
      .max(20)
      .regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/),
    os: z.enum(["win32", "darwin", "linux"]),
    durationMs: z.number().int().min(0).max(86400000),
    outcome: z.enum([
      "ok",
      "failed",
      "cancelled",
      "timeout",
      "client_error",
      "server_error",
    ]),
    previous_drops: z.number().int().positive().max(1000000).optional(),
    retry: z.literal(1).optional(),
  })
  .strict()
  .refine((row) => row.span_id !== row.parent_span_id);
export const desktopBatch = z.array(desktopOperation).min(1).max(16);
export type DesktopOperation = z.infer<typeof desktopOperation>;
