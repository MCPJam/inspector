/** What events-12 and events-13 share: `lastError` after a failed delivery. */
import { firstDelivery, subscribeFailing } from "./failed-delivery.js";
import { isRecord, readUntil } from "./reading.js";
import { RuleCouldNotRun, type RuleContext } from "./types.js";
import { subscribe } from "./webhook-probe.js";

/** How often to refresh while the server has not noted the failure yet. */
const REFRESH_EVERY_MS = 500;
/** The optional status may lag the receiver's 500 response. */
const STATUS_WATCH_MS = 5_000;

/** The parts of the endpoint's answer. Each carries a marker of its own. */
export const ANSWER_PARTS = ["body", "header", "status line"] as const;

export type AnswerPart = (typeof ANSWER_PARTS)[number];

export const markerOf = (part: AnswerPart) =>
  `conformance-marker-${part.replace(" ", "-")}`;

/**
 * `deliveryStatus` of a refresh. Both it and a value of its `lastError` may be
 * missing: the object is optional, and `null` means no error.
 */
export type DeliveryStatus =
  | { kind: "no-status" }
  | { kind: "no-error" }
  | { kind: "error"; lastError: unknown };

function readStatus(result: Record<string, unknown>): DeliveryStatus {
  const { deliveryStatus } = result;
  if (!isRecord(deliveryStatus)) return { kind: "no-status" };
  const { lastError = null } = deliveryStatus;
  return lastError === null
    ? { kind: "no-error" }
    : { kind: "error", lastError };
}

/** Answer every event with a 500 that carries the markers, then refresh. */
export async function statusAfterFailure(
  ctx: RuleContext
): Promise<DeliveryStatus> {
  const endpoint = await subscribeFailing(
    ctx,
    {
      status: 500,
      statusText: markerOf("status line"),
      headers: { "x-marker": markerOf("header") },
      body: { error: markerOf("body") },
    },
    "every-event"
  );
  await firstDelivery(ctx, endpoint);
  let { cursor } = endpoint.subscribed;
  return readUntil(
    ctx,
    async () => {
      const refresh = await subscribe(ctx, endpoint.callback, {
        rest: { cursor: cursor ?? null },
      });
      if (!refresh.ok) {
        throw new RuleCouldNotRun(
          `a refresh of the subscription was refused with ${refresh.code ?? "no code"}`
        );
      }
      ({ cursor } = refresh.result);
      return readStatus(refresh.result);
    },
    ({ kind }) => kind === "error",
    STATUS_WATCH_MS,
    REFRESH_EVERY_MS
  );
}

/** The verdict of a refresh that has no `lastError` to judge. */
export function gradeWithoutError(kind: "no-status" | "no-error") {
  return {
    verdict: "not-applicable",
    message:
      kind === "no-status"
        ? "a refresh after a failed delivery has no deliveryStatus, which is optional"
        : "a refresh after a failed delivery has no lastError",
  } as const;
}
