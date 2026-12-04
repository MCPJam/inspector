import type { ProposedRunCase, ProposedRunSkip } from "../contract/run-cases.js";
import type { PlatformApiClient } from "./client.js";
import { isPlatformApiError } from "./errors.js";
import { operationInputError } from "./resource-selectors.js";
import type { SelectedProjectInfo } from "./show-servers.js";

/**
 * The bounds of one `propose_eval_cases` page (KES-1222): its time, how it
 * waits out throttling, its size, and the cursor to the rest.
 */

/** One call's time: under the client's 30-second request timeout. */
export const PROPOSE_EVAL_CASES_TIME_BUDGET_MS = 25_000;
/**
 * The result's size as the MCP surface prints it (two-space JSON). The text
 * result is cut at 24,000 characters; the rest covers its permalink lines.
 */
export const PROPOSE_EVAL_CASES_SIZE_BUDGET = 20_000;

export interface ProposeEvalCasesResult {
  project: SelectedProjectInfo;
  /** Pass back as `cursor` for the rest. */
  nextCursor?: string;
  skipped: ProposedRunSkip[];
  cases: ProposedRunCase[];
}

/** What one goal or session gives: a case, or why not. */
export type ProposedOutcome = { case: ProposedRunCase } | { skip: ProposedRunSkip };

/** The call's time ran out, or the API's wait would pass it: end the page here. */
export class PageEnd extends Error {}

/**
 * The client, with each read bound by the call's deadline. A throttled read
 * waits the API's `retryAfter` and tries again when the deadline allows it.
 * When it doesn't, or the deadline aborted the read, the page ends: a
 * throttled read is never a skip. Any other failure is the caller's.
 */
export function deadlineClient(
  client: PlatformApiClient,
  deadline: number,
  callerSignal: AbortSignal | undefined
): PlatformApiClient {
  const read = async <T>(call: () => Promise<T>): Promise<T> => {
    for (;;) {
      if (Date.now() >= deadline) throw new PageEnd();
      try {
        return await call();
      } catch (error) {
        if (callerSignal?.aborted) throw error;
        // The client rethrows an abort from our own signal as it is, with no
        // code, so the clock is what tells the deadline apart.
        if (Date.now() >= deadline) throw new PageEnd();
        if (!isPlatformApiError(error) || error.code !== "RATE_LIMITED") throw error;
        const wait = error.retryAfter;
        if (wait === undefined || Date.now() + wait * 1000 >= deadline) throw new PageEnd();
        await new Promise((resolve) => setTimeout(resolve, wait * 1000));
      }
    }
  };
  return new Proxy(client, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => read(() => Promise.resolve(value.apply(target, args)));
    },
  });
}

/** One read per key, shared by every candidate that needs it. */
export function memo<T>(load: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const cache = new Map<string, Promise<T>>();
  return (key) => {
    let hit = cache.get(key);
    if (!hit) cache.set(key, (hit = load(key)));
    return hit;
  };
}

/** Goals or sessions read at once: few, because one credential's requests are capped. */
export const PROPOSE_EVAL_CASES_POOL = 2;

/**
 * Runs the goals or sessions from the cursor on, `limit` of them at most,
 * until the time or the size budget ends the page. The cursor then points at
 * the first one not returned.
 */
export async function fillPage(
  project: SelectedProjectInfo,
  units: ReadonlyArray<() => Promise<ProposedOutcome>>,
  page: { cursor?: string; limit?: number }
): Promise<ProposeEvalCasesResult> {
  const result: ProposeEvalCasesResult = { project, skipped: [], cases: [] };
  const start = readCursor(page.cursor, units.length);
  const end = Math.min(units.length, start + (page.limit ?? units.length));
  const run = pooled(units.slice(start, end), PROPOSE_EVAL_CASES_POOL);
  for (const [offset, pending] of run.outcomes.entries()) {
    const index = start + offset;
    const settled = await pending;
    if ("error" in settled) {
      if (!(settled.error instanceof PageEnd)) throw settled.error;
      result.nextCursor = writeCursor(index);
      break;
    }
    const { outcome } = settled;
    if ("skip" in outcome) {
      result.skipped.push(outcome.skip);
      continue;
    }
    const fit = addCase(result, outcome.case);
    if (fit === "full" || (fit === "alone" && index + 1 < units.length)) {
      result.nextCursor = writeCursor(fit === "full" ? index : index + 1);
      break;
    }
  }
  run.stop();
  if (result.nextCursor === undefined && end < units.length) result.nextCursor = writeCursor(end);
  // The cursor and the skips print before the cases, so a cut text result keeps them.
  return {
    project,
    ...(result.nextCursor !== undefined && { nextCursor: result.nextCursor }),
    skipped: result.skipped,
    cases: result.cases,
  };
}

/** A unit's outcome, or what it threw, held until fillPage reads it in order. */
type Settled = { outcome: ProposedOutcome } | { error: unknown };

/**
 * Starts each unit once the one `size` places before it has settled, so at
 * most `size` run at once. After `stop`, a unit not yet started ends the page.
 */
function pooled(
  units: ReadonlyArray<() => Promise<ProposedOutcome>>,
  size: number
): { outcomes: Array<Promise<Settled>>; stop: () => void } {
  let stopped = false;
  const outcomes: Array<Promise<Settled>> = [];
  for (const [index, unit] of units.entries()) {
    const begin = (): Promise<Settled> =>
      (stopped ? Promise.reject(new PageEnd()) : unit()).then(
        (outcome) => ({ outcome }),
        (error: unknown) => ({ error })
      );
    const before = outcomes[index - size];
    outcomes.push(before ? before.then(begin) : begin());
  }
  return {
    outcomes,
    stop: () => {
      stopped = true;
    },
  };
}

/**
 * Adds a case while the page stays under the size budget. A case over the
 * budget by itself is returned alone, with a note.
 */
function addCase(result: ProposeEvalCasesResult, proposed: ProposedRunCase): "added" | "alone" | "full" {
  const page = {
    ...result,
    nextCursor: writeCursor(Number.MAX_SAFE_INTEGER),
    cases: [...result.cases, proposed],
  };
  if (JSON.stringify(page, null, 2).length <= PROPOSE_EVAL_CASES_SIZE_BUDGET) {
    result.cases.push(proposed);
    return "added";
  }
  if (result.cases.length > 0) return "full";
  proposed.notes.unshift({
    code: "case_over_size_budget",
    message: `This case is over ${PROPOSE_EVAL_CASES_SIZE_BUDGET.toLocaleString("en-US")} characters. An MCP text result stops at 24,000, so read it from the CLI or API to get it whole.`,
  });
  result.cases.push(proposed);
  return "alone";
}

export function writeCursor(index: number): string {
  return btoa(`next:${index}`);
}

function readCursor(cursor: string | undefined, units: number): number {
  if (cursor === undefined) return 0;
  const match = /^next:(\d+)$/.exec(decodeCursor(cursor));
  const next = match ? Number(match[1]) : -1;
  if (next < 0 || next >= units) {
    throw operationInputError(
      "This cursor doesn't belong to this call. Pass the nextCursor the previous page returned, with the same input."
    );
  }
  return next;
}

/** The cursor's text, or "" when it isn't base64. */
function decodeCursor(cursor: string): string {
  return cursor.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(cursor) ? atob(cursor) : "";
}
