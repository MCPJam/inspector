/**
 * events-16: "Webhook delivery requests MUST NOT follow HTTP redirects". Lean
 * model: `sdk/verification/Conformance/Events16.lean`.
 */
import { firstDelivery, subscribeFailing } from "./failed-delivery.js";
import {
  gradeRedirect,
  openRedirects,
  wasFollowed,
  type RedirectCode,
} from "./redirects.js";
import type { EventsRuleCheck } from "./types.js";
import { gradeAll } from "./webhook-probe.js";

export interface Events16Observation {
  /** One event delivery for each redirect code. */
  legs: Array<{ code: RedirectCode; followed: boolean }>;
}

export const events16: EventsRuleCheck<Events16Observation> = {
  id: "events-16",
  title: "An event answered with a redirect is not sent to the new URL",
  description:
    "If your webhook answers an event with a redirect (302 or 307), the server must not call the new URL.",
  specLines: "605",
  modes: ["webhook"],
  needsReceiver: true,
  usesTrigger: true,

  async observe(ctx) {
    const redirects = await openRedirects(ctx);
    for (const redirect of redirects) {
      const { answer, callback } = redirect;
      const endpoint = await subscribeFailing(
        ctx,
        answer,
        "first-attempt",
        callback
      );
      await firstDelivery(ctx, endpoint);
    }
    return {
      legs: await Promise.all(
        redirects.map(async (redirect) => ({
          code: redirect.code,
          followed: await wasFollowed(ctx, redirect),
        }))
      ),
    };
  },

  grade: ({ legs }) =>
    gradeAll(
      legs.map(({ code, followed }) =>
        gradeRedirect("an event", code, followed)
      ),
      "the server did not follow the 302 and 307 redirects of the endpoint"
    ),
};
