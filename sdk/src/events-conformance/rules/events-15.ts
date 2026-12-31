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
  title: "No Retry After 413",
  description:
    "If your webhook answers 413 because an event is too large, the server must not retry that event.",
  specLines: "646",
  modes: ["webhook"],
  needsReceiver: true,
  usesTrigger: true,

  observe: async (ctx) => (await refuseOneEvent(ctx, 413)).outcome,

  grade: (refused) => gradeRefused(413, refused),
};
