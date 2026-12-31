/**
 * events-12: "`lastError` MUST be a server-generated category string, one of
 * `connection_refused`, `timeout`, `tls_error`, `http_4xx`, `http_5xx` or
 * `challenge_failed`." Lean model: `sdk/verification/Conformance/Events12.lean`.
 */
import {
  gradeWithoutError,
  statusAfterFailure,
  type DeliveryStatus,
} from "./delivery-status.js";
import type { EventsRuleCheck } from "./types.js";

const CATEGORIES: readonly unknown[] = [
  "connection_refused",
  "timeout",
  "tls_error",
  "http_4xx",
  "http_5xx",
  "challenge_failed",
];

const SHOWN_CHARS = 80;

export const events12: EventsRuleCheck<DeliveryStatus> = {
  id: "events-12",
  title: "lastError is one of the six listed words",
  description:
    "After a webhook delivery fails, the server's next events/subscribe answer may give the reason in lastError. It must be connection_refused, timeout, tls_error, http_4xx, http_5xx or challenge_failed.",
  specLines: "597",
  modes: ["webhook"],
  needsReceiver: true,
  usesTrigger: true,

  observe: statusAfterFailure,

  grade(status) {
    if (status.kind !== "error") return gradeWithoutError(status.kind);
    const shown = JSON.stringify(status.lastError).slice(0, SHOWN_CHARS);
    return CATEGORIES.includes(status.lastError)
      ? { verdict: "passed", message: `lastError is ${shown}` }
      : {
          verdict: "failed",
          message: `lastError is ${shown}, not one of ${CATEGORIES.join(", ")}`,
        };
  },
};
