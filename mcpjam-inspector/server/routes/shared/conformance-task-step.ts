import { z } from "zod";

const keys = z.array(z.string());
export const taskStepSchema = z
  .object({
    resume: z
      .object({
        wire: z.enum(["legacy", "extension"]),
        taskId: z.string().min(1),
        nextPollAt: z.number().finite(),
        intervalMs: z.number().positive().optional(),
        parked: z.number().int().nonnegative(),
        answered: keys,
        inputKeys: keys.optional(),
        timeline: z.array(
          z.discriminatedUnion("kind", [
            z.object({
              kind: z.literal("read"),
              status: z.string(),
              requests: z.record(z.string(), z.string()),
            }),
            z.object({ kind: z.literal("answered"), keys }),
          ])
        ),
      })
      .strict()
      .optional(),
  })
  .strict()
  .optional();
