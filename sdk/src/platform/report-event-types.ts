import type { DeliveryErrorCategory } from "../mcp-client-manager/events-ext-schemas.js";

/** The two committed report transitions that a verified webhook may receive. */
export type PlatformReportEventName =
  | "report.review_required"
  | "report.published";

export type PlatformReportEventScope = {
  projectId: string;
  reportId: string;
  name: PlatformReportEventName;
};

export type PlatformReportEventWebhook = { mode: "webhook"; url: string };

export type PlatformReportEventSubscribe = PlatformReportEventScope & {
  delivery: PlatformReportEventWebhook & { secret: string };
  ttlMs?: number | null;
  cursor?: string | null;
  maxAgeMs?: number;
};

export type PlatformReportEventUnsubscribe = PlatformReportEventScope & {
  delivery: PlatformReportEventWebhook;
};

export type PlatformReportEventSubscription = {
  resultType: "complete";
  id: string;
  refreshBefore: string;
  cursor: string | null;
  truncated: boolean;
  deliveryStatus?: {
    active: boolean;
    lastDeliveryAt: string | null;
    lastError: DeliveryErrorCategory | null;
    failedSince?: string;
  };
};
