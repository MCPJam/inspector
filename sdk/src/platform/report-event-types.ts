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
    lastError:
      | "connection_refused"
      | "timeout"
      | "tls_error"
      | "http_4xx"
      | "http_5xx"
      | "challenge_failed"
      | null;
    failedSince?: string;
  };
};
