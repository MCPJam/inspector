/**
 * The consent page's calls to the Inspector server, with the person's MCPJam
 * bearer; the binding cookie the mock's authorize endpoint set travels too.
 */

/** The page, at `/mock-consent?mock=<mockId>&request=<requestId>`. */
export const MOCK_CONSENT_PATH = "/mock-consent";
/** The built-in identity's id in a decision. */
export const TEST_USER_IDENTITY = "test-user";

export type ConsentAccount = {
  connectionId: string;
  name: string;
  isDefault: boolean;
  needsReauth: boolean;
};
/** What the mock's live calls act as; `accounts: []` is no account. */
export type ConsentLiveCallsAccount =
  | { kind: "accounts"; accounts: ConsentAccount[] }
  | { kind: "shared"; name: string }
  | { kind: "saved_credentials" }
  | { kind: "none" };

/** `clientId` is the document's URL for a metadata-document client. */
export type ConsentRequest = {
  client: {
    name: string;
    clientId: string;
    registration: "dynamic" | "metadata_document" | "pre_registered";
  };
  redirectUri: string;
  mock: { name: string; realServerName: string | null };
  /** `granted`: the client's current sign-in has it already (step-up). */
  scopes: { scope: string; description: string | null; granted: boolean }[];
  /** Test user is not among them; the page adds it. */
  identities: { id: string; name: string; email: string }[];
  testUser: { email: string };
  currentIdentityId: string | null;
  liveCalls: { serverName: string; account: ConsentLiveCallsAccount } | null;
};

/**
 * Posted with `request`, the request id. `realAccountId` goes with Allow when
 * live calls use the person's own accounts.
 */
export type ConsentDecision = {
  decision: "allow" | "deny";
  identity: string;
  realAccountId?: string;
};

const REASONS = [
  "sign_in_required",
  "request_not_found",
  "request_expired",
  "no_project_access",
  "browser_mismatch",
  "client_document_unreadable",
] as const;
export type ConsentRefusal = {
  reason: (typeof REASONS)[number];
  clientName?: string;
  clientDocument?: {
    host: string;
    /** timeout, too_large, unreachable, bad_status or malformed. */
    problem: string;
  };
};

/** The backend's answer about this request. Retrying will not change it. */
export class ConsentRefusedError extends Error {
  constructor(readonly refusal: ConsentRefusal) {
    super(
      "MCPJam couldn't complete this sign-in request. Start sign-in again from the app.",
    );
  }
}

/** The refusal in a web error envelope's `details`, if it names one. */
export function readRefusal(status: number, body: unknown) {
  const details = (body as { details?: { reason?: unknown } } | null)?.details;
  if (REASONS.some((reason) => reason === details?.reason)) {
    return details as ConsentRefusal;
  }
  return status === 401 ? ({ reason: "sign_in_required" } as const) : null;
}

/** `value` as an `http` or `https` URL, else `null`. */
export function httpUrl(value: unknown): URL | null {
  try {
    const url = new URL(String(value));
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

/** The request this page answers, from its address. */
export type ConsentTarget = { mockId: string; requestId: string };

async function send<T>(
  { mockId, requestId }: ConsentTarget,
  token: string,
  decision?: ConsentDecision,
) {
  const url = `/api/web/mock-auth/${encodeURIComponent(mockId)}/consent`;
  const query = `?request=${encodeURIComponent(requestId)}`;
  const response = await fetch(decision ? url : url + query, {
    method: decision ? "POST" : "GET",
    credentials: "same-origin",
    headers: {
      authorization: `Bearer ${token}`,
      ...(decision ? { "content-type": "application/json" } : {}),
    },
    body: decision && JSON.stringify({ request: requestId, ...decision }),
  }).catch(() => {
    throw new Error(
      "Couldn't reach MCPJam. Check your connection and try again.",
    );
  });
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (response.ok && payload) return payload as T;
  const refusal = response.ok ? null : readRefusal(response.status, payload);
  if (refusal) throw new ConsentRefusedError(refusal);
  throw new Error("MCPJam couldn't answer this sign-in request. Try again.");
}

export function readConsentRequest(target: ConsentTarget, token: string) {
  return send<ConsentRequest>(target, token);
}

// The schemes the backend refuses at registration (`redirectUriProblem` in
// mcpjam-backend's `convex/mockAuth/registration.lib.ts`). Any other scheme is
// a client's own, such as `cursor:`, and is followed (RFC 8252).
const REFUSED_SCHEMES = new Set([
  "javascript:",
  "data:",
  "file:",
  "vbscript:",
  "blob:",
  "about:",
  "ws:",
  "wss:",
  "ftp:",
]);

/** `value` as a URL this page may send the browser to, else `null`. */
export function followableUrl(value: unknown): URL | null {
  try {
    const url = new URL(String(value));
    return REFUSED_SCHEMES.has(url.protocol) ? null : url;
  } catch {
    return null;
  }
}

/** Answer the request; resolves to the client's redirect, unless the backend would refuse its scheme. */
export async function decideConsent(
  target: ConsentTarget,
  decision: ConsentDecision,
  token: string,
) {
  const answer = await send<{ redirectTo?: unknown }>(target, token, decision);
  const url = followableUrl(answer.redirectTo);
  if (!url)
    throw new Error(
      "MCPJam sent a sign-in link this page can't open. Start sign-in again.",
    );
  return url.href;
}
