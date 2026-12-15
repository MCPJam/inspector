import { z } from "zod";

const utf8 = new TextEncoder();
const flag = z.literal(true).optional();
const name = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => utf8.encode(value).length <= 128);
const attempt = z
  .strictObject({
    id: z.uuid(),
    entries: z
      .array(z.tuple([z.enum(["inline", "deferred", "reference"]), name]))
      .max(256),
    empty: flag,
    partial: flag,
  })
  .refine(
    (value) =>
      !value.empty || value.entries.every(([kind]) => kind === "reference"),
  );

export const claudeInventorySchema = z
  .strictObject({
    source: z.enum(["local", "hosted"]),
    attempts: z.array(attempt).max(32),
    partial: flag,
  })
  .refine(
    (value) =>
      (value.attempts.length > 0 || value.partial === true) &&
      new Set(value.attempts.map((item) => item.id)).size ===
        value.attempts.length &&
      utf8.encode(JSON.stringify(value)).length <= 4096,
  );

export type ClaudeInventory = z.infer<typeof claudeInventorySchema>;

export const claudeInventoryPartSchema = z.object({
  type: z.literal("data-claudeInventory"),
  data: z.strictObject({
    turnId: z.string().min(1),
    claudeInventory: claudeInventorySchema,
  }),
});
