import { z } from "zod";

/** Limits on what a receipt holds about the question and its reply. */
export const CLIENT_ACTION_ASKED_MESSAGE_CHARS = 500;
export const CLIENT_ACTION_ASKED_FIELDS = 20;
export const CLIENT_ACTION_FIELD_NAME_CHARS = 128;
export const CLIENT_ACTION_REPLY_CHARS = 4000;

const replyValueSchema = z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.array(z.string()),
]);

/** Field names the backend can store as record keys: printable ASCII, not `$` or `_` first. */
const replyFieldNameSchema = z
  .string()
  .min(1)
  .max(CLIENT_ACTION_FIELD_NAME_CHARS)
  .regex(/^(?![$_])[\x20-\x7e]+$/);

export const clientActionReceiptSchema = z.object({
  id: z.string().uuid(),
  order: z.number().int().nonnegative(),
  actor: z.enum(["persona", "model", "scripted", "person"]),
  surface: z.literal("client"),
  kind: z.enum(["question", "approval"]),
  outcome: z.enum([
    "accepted",
    "declined",
    "cancelled",
    "approved",
    "denied",
    "expired",
    "invalid",
    "unavailable",
    "unsupported",
  ]),
  elapsedMs: z.number().nonnegative(),
  startedAt: z.number().nonnegative(),
  serverId: z.string().min(1).max(256).optional(),
  /** The server's name as a suite names it, so a saved reply can match on it. */
  serverName: z.string().min(1).max(200).optional(),
  toolName: z.string().min(1).max(256).optional(),
  invocationId: z.string().min(1).max(256).optional(),
  /** The question as it was put: its message and form field names. */
  asked: z
    .object({
      message: z.string().max(CLIENT_ACTION_ASKED_MESSAGE_CHARS),
      fields: z
        .array(z.string().min(1).max(CLIENT_ACTION_FIELD_NAME_CHARS))
        .max(CLIENT_ACTION_ASKED_FIELDS)
        .optional(),
    })
    .strict()
    .optional(),
  /**
   * The form values an answered question sent, so a recording can become a
   * saved reply. Values that look like secrets are placeholders by then.
   */
  reply: z
    .object({
      content: z.record(replyFieldNameSchema, replyValueSchema),
    })
    .strict()
    .refine(
      (reply) =>
        JSON.stringify(reply.content).length <= CLIENT_ACTION_REPLY_CHARS,
      {
        message: `A reply may be ${CLIENT_ACTION_REPLY_CHARS} characters at most.`,
      }
    )
    .optional(),
});

export type ClientActionReceipt = z.infer<typeof clientActionReceiptSchema>;
