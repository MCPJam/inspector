import {
  EVENTS_INBOX_ADMIN_TOKEN_HEADER,
  getEventsInboxAdminToken,
  getEventsInboxUrl,
} from "./config.js";

/**
 * Where one inbox's slot routes are, and what authorizes a call to them. The
 * hosted app calls the inbox Worker with the admin token. The local app has no
 * admin token, so it calls the hosted app's relay with the person's own login
 * (`hosted-relay.ts`).
 */
export interface InboxEndpoint {
  /** Everything before `/slots`, with no trailing slash. */
  readonly url: string;
  /** Undefined when this server holds no credential for the inbox. */
  headers(): Promise<Record<string, string> | undefined>;
  /** What a 401 or 403 from this endpoint means. */
  readonly refusal: string;
}

export function adminInboxEndpoint(options: {
  inboxId: string;
  baseUrl?: string;
  adminToken?: string;
}): InboxEndpoint {
  const baseUrl = (options.baseUrl ?? getEventsInboxUrl()).replace(/\/+$/, "");
  const adminToken = options.adminToken ?? getEventsInboxAdminToken();
  return {
    url: `${baseUrl}/admin/i/${encodeURIComponent(options.inboxId)}`,
    headers: async () =>
      adminToken
        ? { [EVENTS_INBOX_ADMIN_TOKEN_HEADER]: adminToken }
        : undefined,
    refusal: "admin credential refused",
  };
}
