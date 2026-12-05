/**
 * Backend tokens for work that outlives the request that started it, or that
 * acts for one approved action (mcpjam-backend `convex/tokenExchangeRoutes.ts`
 * and `convex/backgroundGrantRoutes.ts`). Behind `MCPJAM_TOKEN_EXCHANGE`, like
 * the `sk_` exchange in `token-exchange.ts`.
 *
 * - A background grant: a swarm or goal run, a chat turn's deferred writes, a
 *   plugin operation, a reviewer attempt or a v1 eval run trades the
 *   request's own credential (its browser session or `sk_` key), once, for a
 *   30-minute token scoped to the run's project. The token renews through
 *   `/web/token-renew` while the user, their session or key, and the run's
 *   budget hold, and the run ends the grant when it ends.
 * - An approved action's one-off exchange: an `sk_` key exchanged uncached,
 *   so the token can name the action a person approved.
 *
 * This server never picks the user: it forwards the caller's own credential.
 */
import type { AgentSurface } from "../utils/agent-attribution.js";
import { logger } from "../utils/logger.js";
import {
  BEARER_REFUSED_PREFIX,
  type RenewingBearer,
} from "../utils/run-bearer.js";
import { getInternalBackendConfig } from "./internal-backend.js";
import {
  INSPECTOR_SERVICE_TOKEN_HEADER,
  WORKOS_API_KEY_FEATURE,
} from "./service-credential.js";

export type BackgroundRunKind =
  | "swarm_run"
  | "goal_run"
  | "chat_turn"
  | "plugin_operation"
  | "reviewer_attempt"
  | "eval_run";

/**
 * The budget each kind asks for: its longest run, plus room to record how it
 * ended. The backend caps every grant per kind whatever is asked.
 */
const BUDGET_SECONDS: Record<BackgroundRunKind, number> = {
  swarm_run: 12.5 * 3600,
  goal_run: 12.5 * 3600,
  eval_run: 12.5 * 3600,
  chat_turn: 2 * 3600,
  plugin_operation: 3600,
  reviewer_attempt: 2 * 3600,
};

/** The caller's own credential: a browser session, or an `sk_` key. */
export type GrantSubject =
  | { type: "session"; bearer: string; surface?: AgentSurface }
  | { type: "api_key"; key: string; surface: AgentSurface };

export type GrantedRun = { token: string; expiresAt: number; grantId: string };

export type GrantAnswer =
  | { kind: "granted"; grant: GrantedRun }
  /** The backend refused the credential: 401 unusable, 403 may not act now. */
  | { kind: "refused"; status: 401 | 403; reason?: string; message?: string }
  /** The backend has no grants yet, so the run resolves its bearer as before. */
  | { kind: "unsupported"; status: number };

const REQUEST_TIMEOUT_MS = 10_000;

type BackendAnswer = { status: number; body: Record<string, unknown> };

async function postToBackend(
  path: string,
  init: { bearer?: string; body: Record<string, unknown> },
): Promise<BackendAnswer> {
  const { convexUrl, serviceToken } = getInternalBackendConfig(
    WORKOS_API_KEY_FEATURE,
  );
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${convexUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [INSPECTOR_SERVICE_TOKEN_HEADER]: serviceToken,
        ...(init.bearer ? { Authorization: `Bearer ${init.bearer}` } : {}),
      },
      body: JSON.stringify(init.body),
      signal: controller.signal,
    });
    // Read under the same timeout: a body that never finishes would hold the run.
    return {
      status: response.status,
      body: parseObject(await response.text()),
    };
  } finally {
    clearTimeout(timeout);
  }
}

function parseObject(text: string): Record<string, unknown> {
  try {
    const body: unknown = JSON.parse(text);
    return body !== null && typeof body === "object"
      ? (body as Record<string, unknown>)
      : {};
  } catch {
    return {}; // Judged by its status, like any answer without a body.
  }
}

function refusalOf(answer: BackendAnswer): GrantAnswer & { kind: "refused" } {
  const { reason, error } = answer.body;
  return {
    kind: "refused",
    status: answer.status === 401 ? 401 : 403,
    ...(typeof reason === "string" ? { reason } : {}),
    ...(typeof error === "string" ? { message: error } : {}),
  };
}

/**
 * Asks the backend for a grant for one run. Throws when the backend can't be
 * reached or fails, and `ServiceCredentialUnavailableError` on a server
 * without the service credential.
 */
export async function requestBackgroundGrant(
  subject: GrantSubject,
  run: { kind: BackgroundRunKind; runId: string; projectId: string },
): Promise<GrantAnswer> {
  const answer = await postToBackend("/web/token-exchange", {
    ...(subject.type === "session" ? { bearer: subject.bearer } : {}),
    body: {
      subject_token_type: subject.type,
      ...(subject.type === "api_key" ? { subject_token: subject.key } : {}),
      ...(subject.surface ? { surface: subject.surface } : {}),
      background: {
        runKind: run.kind,
        runId: run.runId,
        projectId: run.projectId,
        budgetSeconds: BUDGET_SECONDS[run.kind],
      },
    },
  });
  if (answer.status === 401 || answer.status === 403) return refusalOf(answer);
  const { token, expiresAt, grantId } = answer.body;
  if (
    answer.status === 200 &&
    typeof token === "string" &&
    typeof expiresAt === "number" &&
    typeof grantId === "string"
  ) {
    return { kind: "granted", grant: { token, expiresAt, grantId } };
  }
  // A backend without grants: no exchange route (404), no `session` subject
  // (400), or an exchange that ignores `background` (200 without `grantId`).
  // A `grantId` means the backend has grants, so a grant this can't use is a
  // failure, not a reason to delegate as before.
  const noGrants =
    answer.status === 200
      ? typeof grantId !== "string"
      : [400, 404].includes(answer.status);
  if (noGrants) return { kind: "unsupported", status: answer.status };
  throw new Error(`Background grant failed (${answer.status})`);
}

export interface GrantBearer extends RenewingBearer {
  readonly grantId: string;
  /** Why the backend refused to renew the grant, or null. */
  refusal(): string | null;
  /** Ends renewal and the grant. Best effort; a second call does nothing. */
  release(): Promise<void>;
}

/** Answers that end renewal: the backend refused this grant. */
const REFUSED_STATUSES = new Set([400, 401, 403, 404]);
/** The soonest a renewal is tried, however short the token's life. */
const MIN_RENEW_DELAY_MS = 5_000;
/** The wait before retrying a renewal that failed for a transient reason. */
const RETRY_DELAY_MS = 15_000;
/** Too close to expiry for a renewal to arrive in time. */
const MIN_RETRY_WINDOW_MS = 2_000;

/**
 * A grant's token, renewed at half its remaining life. A refusal ends renewal
 * and makes the next use throw `token_renewal_failed: <reason>`, so the run
 * stops at its next call; `last()` still has the last token for the writes
 * that record how the run ended. A transient failure is retried while the
 * token has time left.
 */
export function startGrantBearer(
  grant: GrantedRun,
  now: () => number = Date.now,
): GrantBearer {
  let token = grant.token;
  let expiresAt = grant.expiresAt;
  let refused: string | null = null;
  let stopped = false;
  let released: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners: Array<(token: string) => void> = [];
  const log = { grantId: grant.grantId };

  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = setTimeout(() => void renewNow(), delayMs);
    timer.unref?.();
  };
  const halfLife = () => Math.max((expiresAt - now()) / 2, MIN_RENEW_DELAY_MS);

  async function renewNow(): Promise<void> {
    let answer: BackendAnswer | null = null;
    try {
      answer = await postToBackend("/web/token-renew", {
        bearer: token,
        body: {},
      });
    } catch (error) {
      logger.warn("Background grant renewal failed; retrying", {
        ...log,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (stopped) return;
    const renewed = answer?.status === 200 ? answer.body : null;
    if (
      typeof renewed?.token === "string" &&
      typeof renewed.expiresAt === "number"
    ) {
      token = renewed.token;
      expiresAt = renewed.expiresAt;
      for (const listener of listeners) listener(token);
      schedule(halfLife());
      return;
    }
    if (answer && REFUSED_STATUSES.has(answer.status)) {
      const { reason } = answer.body;
      refused = typeof reason === "string" ? reason : `http_${answer.status}`;
      logger.warn("Background grant renewal refused", {
        ...log,
        event: "auth.background_grant_refused",
        reason: refused,
      });
      return;
    }
    // Near expiry the wait shrinks, so the last attempt lands in time.
    const remaining = expiresAt - now();
    if (remaining > MIN_RETRY_WINDOW_MS) {
      schedule(Math.min(RETRY_DELAY_MS, remaining / 2));
    }
  }

  async function revoke(): Promise<void> {
    stopped = true;
    if (timer) clearTimeout(timer);
    try {
      const answer = await postToBackend("/web/token-revoke-grant", {
        bearer: token,
        body: { grantId: grant.grantId },
      });
      if (answer.status !== 200) {
        logger.info("Background grant not ended; it expires on its own", {
          ...log,
          status: answer.status,
        });
      }
    } catch (error) {
      logger.info("Background grant not ended; it expires on its own", {
        ...log,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  schedule(halfLife());
  const bearer: GrantBearer = {
    grantId: grant.grantId,
    current() {
      if (refused) throw new Error(`${BEARER_REFUSED_PREFIX}${refused}`);
      return token;
    },
    last: () => token,
    onRenew(listener) {
      listeners.push(listener);
    },
    refusal: () => refused,
    release() {
      released ??= revoke();
      return released;
    },
  };
  // A run may hold the bearer itself (a v1 eval run's `RunBearer`).
  return bindGrant(bearer, bearer);
}

/**
 * What a run holds (its bearer thunk, an authorizer built on it) mapped to
 * its grant, so whatever ends the run can end the grant without knowing how
 * its bearer was made. A holder whose grant is made later binds only how to
 * end it.
 */
const heldGrants = new WeakMap<
  object,
  { grant?: GrantBearer; release: () => Promise<void> }
>();

export function bindGrant<T extends object>(holder: T, grant: GrantBearer): T {
  heldGrants.set(holder, { grant, release: () => grant.release() });
  return holder;
}

export function bindRelease<T extends object>(
  holder: T,
  release: () => Promise<void>,
): T {
  heldGrants.set(holder, { release });
  return holder;
}

/** The grant behind what a run holds, if it has one. */
export function grantBehind(
  holder: object | undefined,
): GrantBearer | undefined {
  return holder ? heldGrants.get(holder)?.grant : undefined;
}

/** Ends the grant behind what a run holds; anything else is a no-op. */
export async function releaseRunBearer(
  holder: object | undefined,
): Promise<void> {
  if (holder) await heldGrants.get(holder)?.release();
}

/**
 * The caller context for a run's backend calls. A grant's token names its
 * user, organization and project itself, so when the run holds one, the
 * acting-as an org-bound caller would otherwise send is dropped and the
 * token goes as the bearer. Any other run keeps its caller as it is.
 */
export function callerContextForRun<
  T extends {
    authMethod?: string;
    workosUserId?: string;
    mcpjamOrganizationId?: string;
    exchangedBearer?: string;
    exchangedBearerExpiresAt?: number;
  },
>(caller: T, holder: object | undefined): T {
  if (!grantBehind(holder)) return caller;
  return {
    ...caller,
    authMethod: undefined,
    workosUserId: undefined,
    mcpjamOrganizationId: undefined,
    exchangedBearer: undefined,
    exchangedBearerExpiresAt: undefined,
  };
}

export type ApprovedActionExchange =
  | { kind: "exchanged"; token: string }
  | (GrantAnswer & { kind: "refused" })
  | { kind: "unsupported" };

/**
 * An `sk_` key exchanged once, uncached, for a token that names the approved
 * action it executes and the request executing it, so every write the action
 * makes is attributed to the approval. Throws when the backend can't be
 * reached or fails.
 */
export async function exchangeForApprovedAction(
  key: string,
  surface: AgentSurface,
  attribution: { agentActionId: string; requestId?: string },
): Promise<ApprovedActionExchange> {
  const answer = await postToBackend("/web/token-exchange", {
    body: {
      subject_token_type: "api_key",
      subject_token: key,
      surface,
      attribution,
    },
  });
  if (answer.status === 404) return { kind: "unsupported" };
  if (answer.status === 401 || answer.status === 403) return refusalOf(answer);
  const { token } = answer.body;
  if (answer.status === 200 && typeof token === "string") {
    return { kind: "exchanged", token };
  }
  throw new Error(`Token exchange failed (${answer.status})`);
}
