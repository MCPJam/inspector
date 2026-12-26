/**
 * events-9: "Servers MUST reject `events/subscribe` with a non-`https`
 * `delivery.url` (`InvalidParams`)." Lean model:
 * `sdk/verification/Conformance/Events9.lean`.
 */
import type { EventsRuleCheck } from "./types.js";
import {
  controlProblem,
  gradeRefusal,
  INVALID_PARAMS,
  openCallback,
  probeRefusal,
  probeReply,
  subscribe,
  type ProbeReply,
} from "./webhook-probe.js";

export interface Events9Observation {
  /** The scheme of the receiver's own URL, which the control uses. */
  scheme: "https" | "http";
  /** The answer to the normal request. */
  control: ProbeReply;
  /** The answer to the same request with an `http://` callback URL. */
  probe: ProbeReply;
}

export const events9: EventsRuleCheck<Events9Observation> = {
  id: "events-9",
  title: "An http:// callback URL is refused",
  specLines: "622",
  modes: ["webhook"],
  needsReceiver: true,

  async observe(ctx) {
    const callback = await openCallback(ctx);
    const scheme = callback.url.startsWith("https:") ? "https" : "http";
    const control = probeReply(await subscribe(ctx, callback));
    if (control.kind !== "accepted") {
      return { scheme, control, probe: { kind: "unclear" } };
    }
    const url = callback.url.replace(/^https:/, "http:");
    const probe = await probeRefusal(INVALID_PARAMS, () =>
      subscribe(ctx, callback, { url })
    );
    return { scheme, control, probe };
  },

  grade: ({ scheme, control, probe }) =>
    controlProblem(control, scheme) ??
    gradeRefusal("an http:// callback URL", INVALID_PARAMS, probe),
};
