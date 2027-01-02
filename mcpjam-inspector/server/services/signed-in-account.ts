/**
 * Creates the MCPJam account for a signed-in WorkOS user who has none yet.
 *
 * The web app creates the account right after sign-in (`useEnsureDbUser` runs
 * `users:ensureUser`). Someone whose first MCPJam surface is the hosted MCP
 * server or the CLI never runs that code, so they reach `/api/v1` with a valid
 * WorkOS token and no `users` row. Every backend read that resolves the caller
 * then throws "User not found", which production Convex masks and this server
 * answers with a 502.
 *
 * This runs the same mutation with the caller's own bearer. The backend
 * verifies the token and reads the email from its claims exactly as it does
 * for the browser, and creates the user's organization the same way.
 */
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";

/**
 * Mirrors mcpjam-backend `convex/users.ts` by hand. `ensureUser` returns only
 * the id; this variant also says whether the call created the account.
 */
const ensureUserWithOutcome = makeFunctionReference<
  "mutation",
  Record<string, never>,
  unknown
>("users:ensureUserWithOutcome");

export type SignedInAccountOutcome =
  /** The backend created the account on this call. */
  | { kind: "created" }
  /** The account exists, or this process confirmed it recently. */
  | { kind: "ready" }
  /**
   * Nothing was tried: no backend is configured, or the last try for this user
   * failed and the retry window has not passed (that failure was reported).
   */
  | { kind: "skipped" }
  /**
   * `refused`: the backend did not return an account (a token it would not
   * accept, a deleted or suspended account, a token without an email, or an
   * unreachable backend); `error` is what the call threw, if it threw.
   * `timeout`: no answer in time; the request goes on and the call finishes in
   * the background.
   */
  | { kind: "failed"; reason: "refused" | "timeout"; error?: unknown };

export interface SignedInAccountDeps {
  /** Runs `users:ensureUserWithOutcome` as the holder of `bearer`. */
  ensure: (bearer: string) => Promise<unknown>;
  now: () => number;
  timeoutMs: number;
}

/** A confirmed account is not checked again for this long. */
export const ACCOUNT_READY_TTL_MS = 60 * 60_000;
/** After a refusal, the next request waits this long before trying again. */
export const ACCOUNT_RETRY_AFTER_MS = 60_000;
/** How long a request waits for the backend before it goes on without it. */
export const ACCOUNT_TIMEOUT_MS = 5_000;
// Bounds memory when many users hit one replica; the oldest entry goes first.
const MAX_ENTRIES = 10_000;

type Entry = {
  /** Until when the last answer stands. Absent while the first call runs. */
  until?: number;
  answer?: SignedInAccountOutcome;
  pending?: Promise<SignedInAccountOutcome>;
};

const entries = new Map<string, Entry>();

function defaultDeps(): SignedInAccountDeps | null {
  const convexUrl = process.env.CONVEX_URL;
  if (!convexUrl) return null;
  return {
    ensure: (bearer) => {
      const client = new ConvexHttpClient(convexUrl);
      client.setAuth(bearer);
      return client.mutation(ensureUserWithOutcome, {});
    },
    now: Date.now,
    timeoutMs: ACCOUNT_TIMEOUT_MS,
  };
}

function outcomeOf(result: unknown): SignedInAccountOutcome {
  if (!result || typeof result !== "object") {
    return { kind: "failed", reason: "refused" };
  }
  const { userId, created } = result as Record<string, unknown>;
  if (typeof userId !== "string") return { kind: "failed", reason: "refused" };
  return created === true ? { kind: "created" } : { kind: "ready" };
}

function remember(subject: string, entry: Entry): void {
  entries.delete(subject);
  if (entries.size >= MAX_ENTRIES) {
    const oldest = entries.keys().next();
    if (!oldest.done) entries.delete(oldest.value);
  }
  entries.set(subject, entry);
}

/** Calls the backend once and remembers the answer for the next request. */
function startEnsure(
  subject: string,
  bearer: string,
  deps: SignedInAccountDeps,
): Promise<SignedInAccountOutcome> {
  const call = deps
    .ensure(bearer)
    .then(outcomeOf, (error: unknown): SignedInAccountOutcome => ({
      kind: "failed",
      reason: "refused",
      error,
    }))
    .then((answer) => {
      const ttl =
        answer.kind === "failed" ? ACCOUNT_RETRY_AFTER_MS : ACCOUNT_READY_TTL_MS;
      remember(subject, { answer, until: deps.now() + ttl });
      return answer;
    });
  remember(subject, { pending: call });
  return call;
}

/**
 * Makes sure `subject` has an MCPJam account, creating it with `bearer` if
 * not. `subject` must be the verified `sub` of `bearer`: it keys the cache, so
 * concurrent and repeated requests from one user make a single backend call.
 */
export async function ensureSignedInAccount(
  subject: string,
  bearer: string,
  deps: SignedInAccountDeps | null = defaultDeps(),
): Promise<SignedInAccountOutcome> {
  if (!deps) return { kind: "skipped" };
  const now = deps.now();
  const known = entries.get(subject);
  if (known?.answer && known.until !== undefined && known.until > now) {
    return known.answer.kind === "failed"
      ? { kind: "skipped" }
      : { kind: "ready" };
  }

  // A request that joins a call already running reports `ready`, so only the
  // request that started it reports a creation.
  const pending: Promise<SignedInAccountOutcome> = known?.pending
    ? known.pending.then(
        (answer): SignedInAccountOutcome =>
          answer.kind === "created" ? { kind: "ready" } : answer,
      )
    : startEnsure(subject, bearer, deps);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<SignedInAccountOutcome>((resolve) => {
    timer = setTimeout(
      () => resolve({ kind: "failed", reason: "timeout" }),
      deps.timeoutMs,
    );
    timer.unref?.();
  });
  try {
    return await Promise.race([pending, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Forgets every account this process has seen. For tests. */
export function resetSignedInAccountsForTests(): void {
  entries.clear();
}
