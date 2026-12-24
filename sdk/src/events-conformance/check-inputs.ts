import { z } from "zod";
import { EVENTS_CHECK_IDS } from "./types.js";

const args = z.record(z.string(), z.unknown());
const delayMs = z.number().int().min(0).max(300000).optional();
export const eventsModeTargetSchema = z.object({
  eventName: z.string(),
  arguments: args.optional(),
  waitForEventMs: z.number().int().min(100).max(300000).optional(),
  trigger: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("wait") }).strict(),
    z.object({ kind: z.literal("tool"), toolName: z.string().trim().min(1), arguments: args.optional(), delayMs }).strict(),
    z.object({
      kind: z.literal("url"),
      url: z.string().url().regex(/^https?:\/\//i),
      headers: z.record(z.string(), z.string()).optional(),
      body: args.optional(),
      timeoutMs: z.number().int().positive().max(30000).optional(),
      delayMs,
    }).strict(),
  ]).optional(),
}).strict();

export const eventsCheckInputsSchema = z.partialRecord(z.enum(EVENTS_CHECK_IDS), eventsModeTargetSchema);
