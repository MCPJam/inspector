/**
 * The token exchange for auth.md agents and bot-linked chat users
 * (`agent` and `bot_link`, mcpjam-backend `convex/lib/tokenExchange/`).
 *
 * As for `sk_` keys (`token-exchange.ts`), this server forwards the caller's
 * own credential and the backend decides who the token is for: the user who
 * approved the agent, or the user the chat account is linked to. Tokens are
 * cached until a minute before they expire, under a keyed digest so no
 * credential is kept. Refusals are never cached.
 *
 * Behind `MCPJAM_TOKEN_EXCHANGE`, like `sk_` keys. A backend without these
 * subject types answers `unsupported`, and the caller keeps the old path.
 */
import { createHmac, randomBytes } from "node:crypto";
import type { AgentSurface } from "../utils/agent-attribution.js";
import { postExchange, type ExchangeAnswer } from "./token-exchange.js";

/** A cached token is reused until this close to its expiry. */
const REFRESH_BEFORE_EXPIRY_MS = 60_000;

/** A token for an agent's approver or a chat user's linked account. */
export type ExchangedSubject = {
  token: string;
  /** Epoch ms. */
  expiresAt: number;
  /** The MCPJam user (Convex id) and their WorkOS user id. */
  userId: string;
  externalId: string;
  organizationId: string;
};

export type SubjectExchange =
  | { kind: "exchanged"; value: ExchangedSubject }
  | Exclude<ExchangeAnswer, { kind: "answered" }>;

/** The chat user a bot names: the Slack team or Discord guild, and the user. */
export type BotUser = { tenant: string; user: string };

const DIGEST_KEY = randomBytes(32);
const exchangedByKey = new Map<string, ExchangedSubject>();
const inflightByKey = new Map<string, Promise<SubjectExchange>>();

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of exchangedByKey) {
    if (entry.expiresAt <= now) exchangedByKey.delete(key);
  }
}, 5 * 60_000).unref();

function digest(value: string): string {
  return createHmac("sha256", DIGEST_KEY).update(value).digest("hex");
}

/** An agent token, for the user who approved the agent. */
export function exchangeAgentToken(
  agentToken: string,
  surface: AgentSurface,
): Promise<SubjectExchange> {
  return exchangeCached(`agent:${surface}:${digest(agentToken)}`, {
    subject_token_type: "agent",
    subject_token: agentToken,
    surface,
  });
}

/**
 * A bot's credential and the chat user it names, for the account that user
 * linked. `linked` is who this server's own link lookup says that is: it is
 * part of the cache key, so a relink never reuses the old account's token,
 * and an answer for anyone else is an error, never cached.
 */
export function exchangeBotLink(
  credential: string,
  botUser: BotUser,
  linked: { externalId: string; organizationId: string },
): Promise<SubjectExchange> {
  const key = [
    "bot_link",
    digest(credential),
    digest(JSON.stringify([botUser.tenant, botUser.user])),
    linked.externalId,
    linked.organizationId,
  ].join(":");
  return exchangeCached(
    key,
    {
      subject_token_type: "bot_link",
      subject_token: credential,
      bot_user: botUser,
    },
    (value) =>
      value.externalId === linked.externalId &&
      value.organizationId === linked.organizationId,
  );
}

async function exchangeCached(
  key: string,
  request: Record<string, unknown>,
  accept: (value: ExchangedSubject) => boolean = () => true,
): Promise<SubjectExchange> {
  const cached = exchangedByKey.get(key);
  if (cached && cached.expiresAt - Date.now() > REFRESH_BEFORE_EXPIRY_MS) {
    return { kind: "exchanged", value: cached };
  }
  const inflight = inflightByKey.get(key);
  if (inflight) return inflight;
  const exchange = postExchange(request)
    .then((answer): SubjectExchange => {
      exchangedByKey.delete(key);
      if (answer.kind !== "answered") return answer;
      const value = parseSubject(answer.body);
      if (!value) throw new Error("Token exchange failed (200)");
      if (!accept(value)) {
        throw new Error("Token exchange answered for another account");
      }
      exchangedByKey.set(key, value);
      return { kind: "exchanged", value };
    })
    .finally(() => inflightByKey.delete(key));
  inflightByKey.set(key, exchange);
  return exchange;
}

function parseSubject(body: Record<string, unknown>): ExchangedSubject | null {
  const { token, expiresAt, userId, externalId, organizationId } = body;
  if (
    typeof token !== "string" ||
    typeof expiresAt !== "number" ||
    typeof userId !== "string" ||
    typeof externalId !== "string" ||
    typeof organizationId !== "string"
  ) {
    return null;
  }
  return { token, expiresAt, userId, externalId, organizationId };
}

/** Test-only: what the cache holds, to prove no credential is kept. */
export function subjectExchangeCacheForTests(): {
  keys: string[];
  values: ExchangedSubject[];
} {
  return {
    keys: [...exchangedByKey.keys()],
    values: [...exchangedByKey.values()],
  };
}

/** Test-only: forget every exchanged token. */
export function resetSubjectExchangeCacheForTests(): void {
  exchangedByKey.clear();
  inflightByKey.clear();
}
