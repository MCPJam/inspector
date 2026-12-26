/**
 * What events-16 and events-18 share: an endpoint that answers with a redirect
 * to a second URL. The Lean model is
 * `sdk/verification/Conformance/EventsRedirect.lean`.
 */
import type { ReceiveResult } from "../../events/memory-inbox.js";
import { readUntil } from "./reading.js";
import { RuleCouldNotRun, type RuleContext, type RuleGrade } from "./types.js";
import { openCallback, type Callback } from "./webhook-probe.js";

/** HTTP clients treat a POST differently: 302 becomes a GET, 307 stays a POST. */
export const REDIRECT_CODES = [302, 307] as const;

export type RedirectCode = (typeof REDIRECT_CODES)[number];

/** A client follows a redirect at once, so its next request is soon there. */
const FOLLOW_MS = 2_000;

export interface RedirectingEndpoint {
  code: RedirectCode;
  callback: Callback;
  /** The redirect to the second URL. */
  answer: ReceiveResult;
}

/** One callback URL for each code, with a second URL of its own to point to. */
export async function openRedirects(
  ctx: RuleContext
): Promise<RedirectingEndpoint[]> {
  const endpoints: RedirectingEndpoint[] = [];
  for (const code of REDIRECT_CODES) {
    const callback = await openCallback(ctx);
    if (!ctx.receiver?.trapUrl) {
      throw new RuleCouldNotRun(
        "this check answers with a 302 and a 307 redirect, and the run's webhook receiver cannot do that"
      );
    }
    const location = await ctx.receiver.trapUrl(callback.slotId);
    endpoints.push({
      code,
      callback,
      answer: { status: code, headers: { location } },
    });
  }
  return endpoints;
}

/** Did the second URL get a request? */
export async function wasFollowed(
  ctx: RuleContext,
  { callback }: RedirectingEndpoint
): Promise<boolean> {
  const hits = await readUntil(
    ctx,
    async () => (await ctx.receiver?.getRedirectHits(callback.slotId)) ?? [],
    ({ length }) => length > 0,
    FOLLOW_MS
  );
  return hits.length > 0;
}

/** Lean model: `gradeRedirect`. */
export function gradeRedirect(
  what: string,
  code: RedirectCode,
  followed: boolean
): RuleGrade {
  return followed
    ? {
        verdict: "failed",
        message: `the endpoint answered ${what} with a ${code} redirect, and the server sent a request to the URL it names`,
      }
    : { verdict: "passed", message: `did not follow a ${code} redirect` };
}
