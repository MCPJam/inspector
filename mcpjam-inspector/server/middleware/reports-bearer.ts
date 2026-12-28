import type { Context, Next } from "hono";
import { decodeJwt } from "jose";
import { z } from "zod";
import { ErrorCode, WebRouteError } from "../routes/web/errors.js";
import {
  AuthKitVerificationError,
  isReportsResource,
  resolveReportsResourceIndicators,
  resolveWorkosClientId,
  verifyAuthKitResourceToken,
} from "../services/authkit-jwt.js";
import { looksLikeConvexId } from "../routes/v1/convex-id-param.js";
import {
  getServiceCredential,
  INSPECTOR_SERVICE_TOKEN_HEADER,
} from "../services/service-credential.js";
import { getRequestLocal, setRequestLocal } from "./request-local.js";
import {
  assertSessionServable,
  refuseUnservableSession,
} from "./session-revocation.js";

const directoryReads = new Set([
  "me",
  "models",
  "projects",
  "report-preferences",
  "report-event-status",
]);
const projectReads = new Set([
  "servers",
  "hosts",
  "environments",
  "personas",
  "goals",
  "reports",
]);
type Scope = { projectId?: string; reportId?: string };
export function reportsRouteScope(method: string, path: string): Scope | null {
  const segments = path.split("/");
  if (
    segments.shift() !== "" ||
    segments.shift() !== "api" ||
    segments.shift() !== "v1"
  )
    return null;
  const [resource, projectId, group, reportId, action, mode] = segments;
  if (
    segments.length === 1 &&
    ((method === "GET" && directoryReads.has(resource)) ||
      (method === "PATCH" && resource === "report-preferences"))
  )
    return {};
  if (resource !== "projects" || !looksLikeConvexId(projectId ?? ""))
    return null;
  if (
    segments.length === 3 &&
    ((method === "GET" && projectReads.has(group)) ||
      (method === "POST" && group === "reports"))
  )
    return { projectId };
  if (group !== "reports" || !looksLikeConvexId(reportId ?? "")) return null;
  if (
    (segments.length === 4 && method === "GET") ||
    (segments.length === 5 &&
      method === "POST" &&
      ["continue", "export", "event-subscriptions"].includes(action)) ||
    (segments.length === 6 &&
      method === "POST" &&
      action === "event-subscriptions" &&
      mode === "unsubscribe")
  )
    return { projectId, reportId };
  return null;
}

const grantSchema = z.object({
  token: z.string().min(1),
  organizationId: z.string().min(1),
  expiresAt: z.number().int().positive(),
  projectId: z.string().optional(),
  reportId: z.string().optional(),
});
type BoundGrant = z.infer<typeof grantSchema>;
const unavailable = () =>
  new WebRouteError(
    503,
    ErrorCode.INTERNAL_ERROR,
    "Reports authorization is unavailable. Reconnect and try again.",
  );

async function exchange(
  sub: string,
  workosOrganizationId: string | undefined,
  scope: Scope,
  notAfter: number,
): Promise<BoundGrant> {
  const origin = process.env.CONVEX_HTTP_URL,
    credential = getServiceCredential();
  if (!origin || !credential) throw unavailable();
  let response: Response;
  try {
    response = await fetch(new URL("/web/reports-delegated-token", origin), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
      headers: {
        "content-type": "application/json",
        [INSPECTOR_SERVICE_TOKEN_HEADER]: credential,
        "x-mcpjam-acting-as": sub,
      },
      body: JSON.stringify({ workosOrganizationId, ...scope, notAfter }),
    });
  } catch {
    throw unavailable();
  }
  if ([403, 404].includes(response.status))
    throw new WebRouteError(
      403,
      ErrorCode.FORBIDDEN,
      "This account cannot use Reports in the selected workspace. Choose a project you can access.",
    );
  if (!response.ok) throw unavailable();
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw unavailable();
  }
  const parsed = grantSchema.safeParse(data);
  if (
    !parsed.success ||
    parsed.data.projectId !== scope.projectId ||
    parsed.data.reportId !== scope.reportId ||
    parsed.data.expiresAt > notAfter ||
    parsed.data.expiresAt <= Date.now()
  )
    throw unavailable();
  return parsed.data;
}

/** An unverified audience may select stricter verification. It cannot authorize an exchange. */
export async function handleReportsBearer(
  c: Context,
  next: Next,
  original: string,
): Promise<Response | void | null> {
  let decoded;
  try {
    decoded = decodeJwt(original);
  } catch {
    return null;
  }
  const audiences =
    typeof decoded.aud === "string"
      ? [decoded.aud]
      : Array.isArray(decoded.aud)
        ? decoded.aud
        : [];
  if (!audiences.some(isReportsResource)) return null;
  const route = reportsRouteScope(c.req.method, c.req.path);
  if (!route)
    return c.json(
      {
        code: ErrorCode.FORBIDDEN,
        message: "This connection can only use Reports.",
      },
      403,
    );
  const allowed = resolveReportsResourceIndicators(resolveWorkosClientId());
  const notAfter = typeof decoded.exp === "number" ? decoded.exp * 1000 : 0;
  if (
    audiences.length !== 1 ||
    !allowed.includes(audiences[0]) ||
    !Number.isSafeInteger(notAfter) ||
    notAfter <= Date.now()
  )
    return c.json(
      {
        code: ErrorCode.UNAUTHORIZED,
        message: "Reconnect to the Reports service for this environment.",
      },
      401,
    );
  if (
    c.get("authMethod") === "reports_oauth" &&
    getRequestLocal(c, "reportsGrant")
  )
    return next();
  let session;
  try {
    session = await verifyAuthKitResourceToken(original, allowed);
  } catch (error) {
    if (error instanceof AuthKitVerificationError)
      return c.json(
        {
          code: ErrorCode.UNAUTHORIZED,
          message: "Sign in again to use Reports.",
        },
        401,
      );
    throw unavailable();
  }
  if (!session.sub.startsWith("user_"))
    return c.json(
      {
        code: ErrorCode.UNAUTHORIZED,
        message: "Sign in with your workspace account to use Reports.",
      },
      401,
    );
  const refusal = refuseUnservableSession(c, session.sid, {
    requireFresh: false,
  });
  if (refusal) return refusal;
  const grant = await exchange(session.sub, session.orgId, route, notAfter);
  const requestedOrg = c.req.query("organizationId");
  if (requestedOrg && requestedOrg !== grant.organizationId)
    return c.json(
      {
        code: ErrorCode.FORBIDDEN,
        message: "Choose the workspace authorized for this Reports connection.",
      },
      403,
    );
  c.set("authMethod", "reports_oauth");
  c.set("workosUserId", session.sub);
  c.set("mcpjamOrganizationId", grant.organizationId);
  if (session.sid) c.set("workosSessionId", session.sid);
  const subject = session.sub,
    org = session.orgId,
    sid = session.sid,
    path = c.req.path;
  let current = grant;
  let pending: Promise<BoundGrant> | undefined;
  const bearer = async () => {
    assertSessionServable(sid, { requireFresh: false, path });
    if (notAfter <= Date.now()) throw expired();
    if (current.expiresAt > Date.now()) return current.token;
    // A detached run may renew only its original route, identity and expiry.
    pending ??= exchange(subject, org, route, notAfter)
      .then((renewed) => {
        if (renewed.organizationId !== grant.organizationId) throw expired();
        return renewed;
      })
      .finally(() => {
        pending = undefined;
      });
    current = await pending;
    return current.token;
  };
  setRequestLocal(c, "reportsGrant", {
    organizationId: grant.organizationId,
    ...route,
    bearer,
  });
  await next();
}

const expired = () =>
  new WebRouteError(
    401,
    ErrorCode.UNAUTHORIZED,
    "Reports authorization expired. Reconnect and try again.",
  );

export function boundReportBearer(c: Context): () => Promise<string> {
  const grant = getRequestLocal(c, "reportsGrant");
  if (!grant) throw expired();
  return grant.bearer;
}
