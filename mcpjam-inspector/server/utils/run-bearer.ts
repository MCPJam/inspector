import type { TurnAuthorization, TurnDispatchScope } from "../services/turn-authorization.js";

/**
 * A bearer that renews while a run goes on. A scheduled eval's job token
 * lasts minutes and its run can last hours, so the worker renews it
 * (`services/scheduled-evals-worker.ts`) and the run reads it at the moment
 * of each call rather than once at the start.
 */
export interface RenewingBearer {
  current(): string;
  authorizeForDispatch?(scope?: TurnDispatchScope): Promise<string>;
  /** The bearer is restricted to detached Suite dispatches with saved scope. */
  requiresDetachedDispatchScope?: boolean;
  /**
   * The last token the backend issued, even after it refused to renew. Only
   * for the writes that end a run: an iteration's terminal state, its
   * uploads, cleanup. The backend still checks it, and it expires on its own.
   */
  last(): string;
  /** Called with each renewed token, for a client that keeps one. */
  onRenew(listener: (token: string) => void): void;
}

/** The Convex bearer an eval run calls the backend with. */
export type RunBearer = string | RenewingBearer;

/** How a renewing bearer's next use fails once the backend refused to renew it. */
export const BEARER_REFUSED_PREFIX = "token_renewal_failed: ";

export function isBearerRefusal(error: unknown): error is Error {
  return (
    error instanceof Error && error.message.startsWith(BEARER_REFUSED_PREFIX)
  );
}

/** The token to send now. */
export function bearerNow(bearer: RunBearer): string {
  return typeof bearer === "string" ? bearer : bearer.current();
}

export function bearerForDispatch(
  bearer: RunBearer,
  scope?: TurnDispatchScope,
): Promise<string> {
  if (typeof bearer === "string") return Promise.resolve(bearer);
  return bearer.authorizeForDispatch?.(scope) ?? Promise.resolve(bearer.current());
}

/**
 * The token for the writes that end a run, which must land after a refused
 * renewal so the run's end is recorded with the reason it stopped. See
 * {@link RenewingBearer.last}.
 */
export function bearerForCleanup(bearer: RunBearer): string {
  return typeof bearer === "string" ? bearer : bearer.last();
}

export function stopRunBearer(bearer: RunBearer): void {
  if (typeof bearer !== "string" && "stop" in bearer && typeof bearer.stop === "function") {
    bearer.stop();
  }
}

export interface SwitchableRunBearer extends RenewingBearer {
  switchTo(bearer: RunBearer): void;
  stop(): void;
}

export function createSwitchableRunBearer(initial: string): SwitchableRunBearer {
  let active: RunBearer = initial;
  let stopped = false;
  const listeners = new Set<(token: string) => void>();

  return {
    get requiresDetachedDispatchScope() {
      return typeof active !== "string" && active.requiresDetachedDispatchScope === true;
    },
    current() {
      if (stopped) throw new Error(`${BEARER_REFUSED_PREFIX}stopped`);
      return bearerNow(active);
    },
    authorizeForDispatch(scope) {
      if (stopped) return Promise.reject(new Error(`${BEARER_REFUSED_PREFIX}stopped`));
      return bearerForDispatch(active, scope);
    },
    last: () => bearerForCleanup(active),
    onRenew(listener) {
      if (!stopped) listeners.add(listener);
    },
    switchTo(bearer) {
      if (stopped) {
        stopRunBearer(bearer);
        return;
      }
      if (active === bearer) return;
      active = bearer;
      if (typeof bearer !== "string") {
        bearer.onRenew((token) => {
          if (stopped) return;
          let firstError: unknown;
          let failed = false;
          for (const listener of listeners) {
            try {
              listener(token);
            } catch (error) {
              if (!failed) firstError = error;
              failed = true;
            }
          }
          if (failed) throw firstError;
        });
      }
      const token = bearerNow(bearer);
      let firstError: unknown;
      let failed = false;
      for (const listener of listeners) {
        try {
          listener(token);
        } catch (error) {
          if (!failed) firstError = error;
          failed = true;
        }
      }
      if (failed) throw firstError;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      stopRunBearer(active);
      listeners.clear();
    },
  };
}

/** An auth header, or a function that returns the current one. */
export type AuthHeaderSource = string | (() => string);

/** The auth header to send now. */
export function authHeaderNow(source: AuthHeaderSource): string {
  return typeof source === "function" ? source() : source;
}

/** Applies the token now and again on every renewal (`ConvexHttpClient.setAuth`). */
export function followBearer(
  bearer: RunBearer,
  apply: (token: string) => void,
): void {
  apply(bearerNow(bearer));
  if (typeof bearer !== "string") bearer.onRenew(apply);
}

/**
 * The stream engine reads a turn's authorization on every step through this,
 * so a long turn keeps working across a renewal. Undefined for a plain token,
 * which the engine already sends as-is.
 */
export function bearerTurnAuthorization(
  bearer: RunBearer,
  dispatchScope?: TurnDispatchScope,
): TurnAuthorization | undefined {
  if (typeof bearer === "string") return undefined;
  return {
    dispatchScope,
    start: () => {},
    getAuthorization: async (scope) =>
      `Bearer ${await bearerForDispatch(bearer, scope ?? dispatchScope)}`,
    getCleanupAuthorization: async () => `Bearer ${bearer.last()}`,
    dispose: () => {},
  };
}
export function requiresDetachedDispatchScope(bearer: RunBearer): boolean {
  return typeof bearer !== "string" && bearer.requiresDetachedDispatchScope === true;
}

/** How often a refreshing bearer asks for a fresh token. */
export const REFRESH_BEARER_EVERY_MS = 60_000;

/**
 * A bearer for detached work that outlives the request it started in. It
 * begins with the request's own token and swaps in `refresh()`'s answer at
 * once and then every minute. A hosted browser's access token lives a few
 * minutes, so a run that kept it would lose its heartbeat and writes partway
 * through ("Worker heartbeat lost"). A failed refresh keeps the current token
 * and tries again next time. Call `stop()` when the work is over.
 */
export function startRefreshingBearer(options: {
  initial: string;
  refresh: () => Promise<string>;
  everyMs?: number;
  onError?: (error: unknown) => void;
}): RenewingBearer & { stop(): void } {
  const everyMs = options.everyMs ?? REFRESH_BEARER_EVERY_MS;
  let token = options.initial;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners: Array<(token: string) => void> = [];

  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = setTimeout(() => void refreshNow(), delayMs);
    timer.unref?.();
  };
  const refreshNow = async () => {
    try {
      const next = await options.refresh();
      if (!stopped && next && next !== token) {
        token = next;
        for (const listener of listeners) listener(token);
      }
    } catch (error) {
      if (!stopped) options.onError?.(error);
    }
    schedule(everyMs);
  };

  schedule(0);
  return {
    current: () => token,
    last: () => token,
    onRenew(listener) {
      listeners.push(listener);
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
