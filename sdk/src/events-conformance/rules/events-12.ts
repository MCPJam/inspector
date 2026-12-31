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
    const { lastError } = status;
    return CATEGORIES.includes(lastError)
      ? { verdict: "passed", message: `lastError is "${lastError}"` }
      : {
          verdict: "failed",
          // Any other value is text the server made up. It can quote a secret
          // that a check does not know, such as the login token.
          message: `lastError is not one of ${CATEGORIES.join(", ")}. Its value is hidden, because it may hold a secret`,
        };
  },
};
