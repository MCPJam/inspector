/**
 * The backend's token exchange (`POST /web/token-exchange`, mcpjam-backend
 * `convex/tokenExchangeRoutes.ts`), for `sk_` keys. Agents and bot-linked
 * chat users use the same call (`token-exchange-subjects.ts`).
 *
 * The backend validates the key with WorkOS, checks its organization binding,
 * expiry and owner, and answers with a delegated token for the key's user in
 * the key's organization, for at most 10 minutes. This server never picks the
 * user: it forwards the caller's own credential.
 *
 * Behind `MCPJAM_TOKEN_EXCHANGE`. Off, `bearer-auth.ts` validates keys itself
 * and calls the backend with acting-as, exactly as before, so turning the
 * switch off is the rollback.
 */
import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import type { AgentSurface } from "../utils/agent-attribution.js";
import { getInternalBackendConfig } from "./internal-backend.js";
import {
  INSPECTOR_SERVICE_TOKEN_HEADER,
  WORKOS_API_KEY_FEATURE,
} from "./service-credential.js";

const EXCHANGE_PATH = "/web/token-exchange";
const EXCHANGE_TIMEOUT_MS = 10_000;
/** A cached token is reused until this close to its expiry. */
const REFRESH_BEFORE_EXPIRY_MS = 60_000;

const gatewayLimit = z.object({
  capacity: z.number().int().positive(),
  ratePerMinute: z.number().int().positive(),
});
const gatewayAdmissionPolicy = z.object({
  plan: z.enum(["free", "pro", "team", "enterprise"]),
  apiRead: gatewayLimit,
  mcpOperation: gatewayLimit,
});

/**
 * Whether `sk_` keys, agent tokens and bot credentials go through the
 * exchange. Read per call, like `config.ts`.
 */
export function isTokenExchangeEnabled(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): boolean {
  const value = env.MCPJAM_TOKEN_EXCHANGE?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "on";
}

export type ExchangedApiKey = {
  token: string;
  /** Epoch ms. */
  expiresAt: number;
  apiKeyId: string;
  /** The key's MCPJam user (Convex id) and WorkOS user id. */
  userId: string;
  externalId: string;
  organizationId: string;
  policy?: z.infer<typeof gatewayAdmissionPolicy>;
};

export type ApiKeyExchange =
  | { kind: "exchanged"; value: ExchangedApiKey }
  /** The backend refused the key: 401 unusable, 403 its user may not act. */
  | { kind: "refused"; status: 401 | 403; reason?: string; message?: string }
  /** The backend predates the exchange (no route), so keys are validated here. */
  | { kind: "unsupported" };

/**
 * Exchanged tokens by a keyed digest of the key and the surface. The raw key
 * is never stored: it lives only for the request that carried it and the
 * exchange call it makes. The digest is an HMAC under a random key made at
 * startup, so a digest means nothing outside this process. API keys are
 * long random values, so a fast keyed hash is the right tool here; a slow
 * password hash would only add latency to every request.
 */
const CACHE_DIGEST_KEY = randomBytes(32);
const exchangedByDigest = new Map<string, ExchangedApiKey>();
const inflightByDigest = new Map<string, Promise<ApiKeyExchange>>();

setInterval(() => {
  const now = Date.now();
  for (const [digest, entry] of exchangedByDigest) {
    if (entry.expiresAt <= now) exchangedByDigest.delete(digest);
  }
}, 5 * 60_000).unref();

function cacheKey(apiKey: string, surface: AgentSurface): string {
  return `${surface}:${createHmac("sha256", CACHE_DIGEST_KEY).update(apiKey).digest("hex")}`;
}

export function evictExchangedApiKey(
  apiKey: string,
  surface: AgentSurface,
  refusedToken: string,
): void {
  const key = cacheKey(apiKey, surface);
  if (exchangedByDigest.get(key)?.token === refusedToken) {
    exchangedByDigest.delete(key);
  }
}

/**
 * The token for this key: cached until a minute before it expires, else
 * exchanged once however many requests ask at the same moment. Refusals are
 * never cached, so a fixed key works on its next request. Throws
 * `ServiceCredentialUnavailableError` on a server without the service
 * credential, and an `Error` when the backend can't be reached or fails.
 */
export async function exchangeApiKey(
  apiKey: string,
  surface: AgentSurface,
): Promise<ApiKeyExchange> {
  const key = cacheKey(apiKey, surface);
  const cached = exchangedByDigest.get(key);
  if (cached && cached.expiresAt - Date.now() > REFRESH_BEFORE_EXPIRY_MS) {
    return { kind: "exchanged", value: cached };
  }
  const inflight = inflightByDigest.get(key);
  if (inflight) return inflight;
  const exchange = requestExchange(apiKey, surface)
    .then((result) => {
      if (result.kind === "exchanged") exchangedByDigest.set(key, result.value);
      else exchangedByDigest.delete(key);
      return result;
    })
    .finally(() => inflightByDigest.delete(key));
  inflightByDigest.set(key, exchange);
  return exchange;
}

async function requestExchange(
  apiKey: string,
  surface: AgentSurface,
): Promise<ApiKeyExchange> {
  const answer = await postExchange({
    subject_token_type: "api_key",
    subject_token: apiKey,
    surface,
  });
  if (answer.kind !== "answered") return answer;
  const exchanged = parseExchanged(answer.body);
  if (!exchanged) throw new Error("Token exchange failed (200)");
  return { kind: "exchanged", value: exchanged };
}

/** The exchange's answer, before a subject type reads its fields. */
export type ExchangeAnswer =
  | { kind: "answered"; body: Record<string, unknown> }
  | { kind: "refused"; status: 401 | 403; reason?: string; message?: string }
  | { kind: "unsupported" };

/**
 * One call to the exchange with the service credential. `unsupported` when
 * the backend predates the route, or (for the types added after it) the
 * subject type. Throws when the backend can't be reached or fails.
 */
export async function postExchange(
  request: Record<string, unknown>,
): Promise<ExchangeAnswer> {
  const { convexUrl, serviceToken } = getInternalBackendConfig(
    WORKOS_API_KEY_FEATURE,
  );
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), EXCHANGE_TIMEOUT_MS);
  let status: number;
  let ok: boolean;
  let body: Record<string, unknown>;
  try {
    const response = await fetch(`${convexUrl}${EXCHANGE_PATH}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [INSPECTOR_SERVICE_TOKEN_HEADER]: serviceToken,
      },
      body: JSON.stringify(request),
      signal: controller.signal,
    });
    // The exchange route never answers 404 itself; Convex routing does when
    // the backend predates it.
    if (response.status === 404) return { kind: "unsupported" };
    ({ status, ok } = response);
    // Read under the same timeout: a body that never finishes would otherwise
    // hold the request, and every other request with this key waiting on it.
    body = parseJsonObject(await response.text());
  } finally {
    clearTimeout(timeout);
  }
  // A backend from before a subject type was added refuses the type itself.
  if (status === 400 && body.code === "unsupported_subject_token_type") {
    return { kind: "unsupported" };
  }
  if (status === 401 || status === 403) {
    return {
      kind: "refused",
      status,
      ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
      ...(typeof body.error === "string" ? { message: body.error } : {}),
    };
  }
  if (!ok || body.ok !== true) {
    throw new Error(`Token exchange failed (${status})`);
  }
  return { kind: "answered", body };
}

function parseJsonObject(text: string): Record<string, unknown> {
  try {
    const body: unknown = JSON.parse(text);
    return body !== null && typeof body === "object"
      ? (body as Record<string, unknown>)
      : {};
  } catch {
    return {}; // Judged by its status, like any answer without a body.
  }
}

function parseExchanged(body: Record<string, unknown>): ExchangedApiKey | null {
  const { token, expiresAt, apiKeyId, userId, externalId, organizationId } =
    body;
  if (
    body.ok !== true ||
    typeof token !== "string" ||
    typeof expiresAt !== "number" ||
    typeof apiKeyId !== "string" ||
    typeof userId !== "string" ||
    typeof externalId !== "string" ||
    typeof organizationId !== "string"
  ) {
    return null;
  }
  const policy = gatewayAdmissionPolicy.safeParse(body.policy);
  return {
    token,
    expiresAt,
    apiKeyId,
    userId,
    externalId,
    organizationId,
    ...(policy.success ? { policy: policy.data } : {}),
  };
}

/** Test-only: what the cache holds, to prove no raw key is kept. */
export function tokenExchangeCacheForTests(): {
  keys: string[];
  values: ExchangedApiKey[];
} {
  return {
    keys: [...exchangedByDigest.keys()],
    values: [...exchangedByDigest.values()],
  };
}

/** Test-only: forget every exchanged token. */
export function resetTokenExchangeCacheForTests(): void {
  exchangedByDigest.clear();
  inflightByDigest.clear();
}
