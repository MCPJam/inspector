import { z } from "zod";

const utf8 = new TextEncoder();
const flag = z.literal(true).optional();
const name = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value) =>
      value.trim() === value &&
      !/[\p{Cc}\p{Cs}]/u.test(value) &&
      utf8.encode(value).length <= 128,
  );
const attempt = z
  .strictObject({
    id: z.uuid(),
    entries: z
      .array(z.tuple([z.enum(["inline", "deferred", "reference"]), name]))
      .max(256),
    empty: flag,
    partial: flag,
  })
  .refine((value) =>
    value.empty
      ? value.entries.every(([kind]) => kind === "reference")
      : value.entries.length > 0 || value.partial,
  );

const expanded = z
  .strictObject({
    source: z.enum(["local", "hosted"]),
    attempts: z.array(attempt).min(1).max(32),
    partial: flag,
  })
  .refine(
    (value) =>
      new Set(value.attempts.map((item) => item.id)).size ===
      value.attempts.length,
  );

export type ClaudeInventory = z.infer<typeof expanded>;

export function compactInventory(value: ClaudeInventory) {
  const lists = new Map<string, number>();
  const attempts = value.attempts.map((item, index) => {
    const key = JSON.stringify([item.entries, item.empty, item.partial]);
    const prior = lists.get(key);
    if (prior !== undefined) return { ...item, entries: prior };
    lists.set(key, index);
    return item;
  });
  return { ...value, attempts };
}

// References are strictly backwards to literal lists, never chains.
export const claudeInventorySchema = z
  .strictObject({
    source: z.enum(["local", "hosted"]),
    attempts: z
      .array(
        z.strictObject({
          ...attempt.shape,
          entries: z.union([
            attempt.shape.entries,
            z.number().int().min(0).max(31),
          ]),
        }),
      )
      .min(1)
      .max(32),
    partial: flag,
  })
  .refine((value) => utf8.encode(JSON.stringify(value)).length <= 4096)
  .transform((value, ctx) => ({
    ...value,
    attempts: value.attempts.map((item, index) => {
      if (typeof item.entries !== "number")
        return { ...item, entries: item.entries };
      const prior = value.attempts[item.entries];
      if (
        item.entries >= index ||
        !prior ||
        typeof prior.entries === "number" ||
        prior.empty !== item.empty ||
        prior.partial !== item.partial
      ) {
        ctx.addIssue({
          code: "custom",
          message: "Invalid attempt list reference",
        });
        return z.NEVER;
      }
      return { ...item, entries: prior.entries };
    }),
  }))
  .pipe(expanded);

export const claudeInventoryPartSchema = z.object({
  type: z.literal("data-claudeInventory"),
  data: z.strictObject({
    turnId: z.string().min(1),
    claudeInventory: claudeInventorySchema,
  }),
});
