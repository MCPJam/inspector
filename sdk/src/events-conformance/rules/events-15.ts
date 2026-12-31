/**
 * events-15: "Servers MUST treat `413` as a non-retryable failure for that
 * event." Lean model: `sdk/verification/Conformance/Events15.lean`.
 */
import {
  gradeRefused,
  refuseOneEvent,
  type RefusedEvent,
} from "./failed-delivery.js";
import type { EventsRuleCheck } from "./types.js";

export const events15: EventsRuleCheck<RefusedEvent> = {
  id: "events-15",
  title: "An event answered with 413 (too big) is not retried",
  description:
    "If your server retries failed events, it must not retry one that your webhook answered with 413.",
  specLines: "646",
  modes: ["webhook"],
  needsReceiver: true,
  usesTrigger: true,

  observe: async (ctx) => (await refuseOneEvent(ctx, 413)).outcome,

  grade: (refused) => gradeRefused(413, refused),
};
