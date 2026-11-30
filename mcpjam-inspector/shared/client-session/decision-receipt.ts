import {
  CLIENT_ACTION_ASKED_FIELDS,
  CLIENT_ACTION_ASKED_MESSAGE_CHARS,
  CLIENT_ACTION_FIELD_NAME_CHARS,
  CLIENT_ACTION_REPLY_CHARS,
  clientActionReceiptSchema,
  type ClientActionReceipt,
} from "@mcpjam/sdk/contract";
import { readsAsSecret } from "../log-scrubber";
import type { ClientDecision } from "./types";

/** What a reply keeps in place of a value that reads as a secret. */
export const SECRET_PLACEHOLDER = "{{secret:?}}";

/** What the person saw when they decided, as the Playground knows it. */
export interface DecisionContext {
  serverId?: string;
  serverName?: string;
  toolName?: string;
  invocationId?: string;
  /** A question's message. */
  message?: string;
  /** A form question's field names. */
  fields?: readonly string[];
}

type ReplyValue = string | number | boolean | string[];

const REPLY_FIELD_NAME = /^(?![$_])[\x20-\x7e]+$/;

/**
 * A receipt for one decision a person made, or `undefined` for a decision
 * that isn't a question or an approval. Over-long values are cut to the
 * receipt's limits rather than failing, except the reply: one that doesn't
 * fit is left out whole, because a partial reply would replay as a different
 * answer.
 */
export function buildDecisionReceipt(input: {
  id: string;
  order: number;
  startedAt: number;
  decidedAt: number;
  decision: ClientDecision;
  context: DecisionContext;
}): ClientActionReceipt | undefined {
  const { decision, context } = input;
  const base = {
    id: input.id,
    order: input.order,
    actor: "person" as const,
    surface: "client" as const,
    startedAt: input.startedAt,
    elapsedMs: Math.max(0, input.decidedAt - input.startedAt),
    ...optionalString("serverId", context.serverId, 256),
    ...optionalString("serverName", context.serverName, 200),
    ...optionalString("toolName", context.toolName, 256),
    ...optionalString("invocationId", context.invocationId, 256),
  };
  let candidate: ClientActionReceipt;
  if (decision.kind === "decide") {
    candidate = { ...base, kind: "approval", outcome: decision.approved ? "approved" : "denied" };
  } else if (decision.kind === "answer") {
    const outcome = ({ accept: "accepted", decline: "declined", cancel: "cancelled" } as const)[decision.action];
    const reply = decision.action === "accept" ? replyFrom(decision.content) : undefined;
    candidate = {
      ...base,
      kind: "question",
      outcome,
      ...(context.message !== undefined && { asked: askedFrom(context.message, context.fields) }),
      ...(reply && { reply }),
    };
  } else {
    return undefined;
  }
  const parsed = clientActionReceiptSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

function optionalString<K extends string>(key: K, value: string | undefined, max: number) {
  return value && value.length <= max ? ({ [key]: value } as Record<K, string>) : {};
}

function askedFrom(message: string, fields: readonly string[] | undefined) {
  const names = (fields ?? [])
    .filter((name) => name.length > 0 && name.length <= CLIENT_ACTION_FIELD_NAME_CHARS)
    .slice(0, CLIENT_ACTION_ASKED_FIELDS);
  return {
    message: message.slice(0, CLIENT_ACTION_ASKED_MESSAGE_CHARS),
    ...(names.length && { fields: names }),
  };
}

function replyFrom(content: Readonly<Record<string, unknown>> | undefined) {
  if (!content) return undefined;
  const values: Record<string, ReplyValue> = {};
  for (const [name, value] of Object.entries(content)) {
    if (!REPLY_FIELD_NAME.test(name) || name.length > CLIENT_ACTION_FIELD_NAME_CHARS) return undefined;
    if (!isReplyValue(value)) return undefined;
    values[name] = withoutSecrets(name, value);
  }
  if (JSON.stringify(values).length > CLIENT_ACTION_REPLY_CHARS) return undefined;
  return { content: values };
}

/** A reply value that reads as a secret is kept as the placeholder a case asks the author to fill. */
function withoutSecrets(name: string, value: ReplyValue): ReplyValue {
  if (typeof value === "string") return readsAsSecret(name, value) ? SECRET_PLACEHOLDER : value;
  if (Array.isArray(value)) return value.map((item) => (readsAsSecret(name, item) ? SECRET_PLACEHOLDER : item));
  // A number or flag under a secret's name is kept back too.
  return readsAsSecret(name, String(value)) ? SECRET_PLACEHOLDER : value;
}

function isReplyValue(value: unknown): value is ReplyValue {
  return typeof value === "string" || typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value)) ||
    (Array.isArray(value) && value.every((item) => typeof item === "string"));
}
