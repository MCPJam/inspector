/**
 * events-8: "Servers MUST reject calls without an authorized principal with
 * `Forbidden`." Lean model: `sdk/verification/Conformance/Events8.lean`.
 */
import { needsNoArguments, readEventTypes } from "./reading.js";
import type { EventsRuleCheck, RuleGrade } from "./types.js";
import {
  FORBIDDEN,
  gradeAll,
  gradeRefusal,
  openCallback,
  probeRefusal,
  type ProbeReply,
} from "./webhook-probe.js";

export interface Events8Observation {
  /**
   * Apart from the login the requests were valid: the callback URL is https,
   * the server offers this event by webhook to callers with no login too, and
   * its arguments are known. Only then does a wrong code say something about
   * the login.
   */
  valid: boolean;
  subscribe: ProbeReply;
  unsubscribe: ProbeReply;
}

function gradeCall(
  method: string,
  valid: boolean,
  reply: ProbeReply
): RuleGrade {
  const grade = gradeRefusal(`${method} with no login`, FORBIDDEN, reply);
  return grade.verdict === "failed" && reply.kind === "refused" && !valid
    ? {
        verdict: "could-not-run",
        message: `${grade.message}, but the request may be invalid for another reason`,
      }
    : grade;
}

export const events8: EventsRuleCheck<Events8Observation> = {
  id: "events-8",
  title: "Subscription Changes Require Login",
  description:
    "If the caller is not signed in, the server must reject both `events/subscribe` and `events/unsubscribe` with `Forbidden`.",
  specLines: "477",
  modes: ["webhook"],
  needsReceiver: true,

  async observe(ctx) {
    const { url, secret } = await openCallback(ctx);
    const delivery = { mode: "webhook", url };
    return ctx.withoutLogin(async (request) => {
      const { eventTypes } = await readEventTypes((params) =>
        request("events/list", params)
      );
      const type = eventTypes.find(({ name }) => name === ctx.target.name);
      const hasArguments = Object.keys(ctx.target.arguments).length > 0;
      return {
        valid:
          url.startsWith("https:") &&
          type !== undefined &&
          type.delivery.includes("webhook") &&
          (hasArguments || needsNoArguments(type)),
        subscribe: await probeRefusal(FORBIDDEN, () =>
          request("events/subscribe", {
            ...ctx.target,
            delivery: { ...delivery, secret },
            cursor: null,
          })
        ),
        // Also cancels a subscription the server should not have made.
        unsubscribe: await probeRefusal(FORBIDDEN, () =>
          request("events/unsubscribe", { ...ctx.target, delivery })
        ),
      };
    });
  },

  grade({ valid, subscribe, unsubscribe }) {
    const grade = gradeAll(
      [
        gradeCall("events/subscribe", valid, subscribe),
        gradeCall("events/unsubscribe", valid, unsubscribe),
      ],
      `with no login, events/subscribe and events/unsubscribe were refused with ${FORBIDDEN}`
    );
    const accepted = [subscribe, unsubscribe].some(
      ({ kind }) => kind === "accepted"
    );
    return accepted
      ? {
          ...grade,
          message: `${grade.message}. The check left out the token and headers, but a key in the server URL would still be a login`,
        }
      : grade;
  },
};
