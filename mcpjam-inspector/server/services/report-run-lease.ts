import type { Context } from "hono";
import { z } from "zod";
import { getRequestLocal } from "../middleware/request-local.js";
import { ErrorCode, WebRouteError } from "../routes/web/errors.js";
import {
  getServiceCredential,
  INSPECTOR_SERVICE_TOKEN_HEADER,
} from "./service-credential.js";

import type { JourneyBearerFactory } from "./sessionSimulation/accepted-run-bearer.js";

const responseSchema = z.object({
  token: z.string().min(1),
  lease: z.string().min(1).optional(),
  expiresAt: z.number().int().positive(),
  deadline: z.number().int().positive(),
  projectId: z.string(),
  reportId: z.string(),
  journeyRunId: z.string(),
});

const unavailable = () =>
  new WebRouteError(
    503,
    ErrorCode.SERVER_UNREACHABLE,
    "The evaluation could not get permission to run. Check the report status before retrying.",
  );
const refused = () =>
  new WebRouteError(
    403,
    ErrorCode.FORBIDDEN,
    "This evaluation is no longer authorized. Open the report to check its status.",
  );

/** Capture the approved report while the request is live. Its authority ends at the OAuth expiry. */
function executionPeer(c: Context, projectId: string) {
  if (c.get("authMethod") !== "reports_oauth") return undefined;
  const grant = getRequestLocal(c, "reportsGrant");
  if (!grant?.reportId || grant.projectId !== projectId) throw refused();
  const { reportId, bearer } = grant;
  const origin = process.env.CONVEX_HTTP_URL;
  const credential = getServiceCredential();
  if (!origin || !credential) throw unavailable();
  const peer = credential;

  async function exchange(path: string, body: object, authorization?: string) {
    let response: Response;
    try {
      response = await fetch(new URL(path, origin), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(12_000),
        headers: {
          "content-type": "application/json",
          [INSPECTOR_SERVICE_TOKEN_HEADER]: peer,
          ...(authorization
            ? { authorization: `Bearer ${authorization}` }
            : {}),
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw unavailable();
    }
    if ([401, 403, 404, 409].includes(response.status)) throw refused();
    if (!response.ok) throw unavailable();
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw unavailable();
    }
    return data;
  }
  return { reportId, bearer, request: exchange };
}

function parseExecution<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) throw unavailable();
  return result.data;
}

export function reportRunLeaseForRequest(
  c: Context,
  projectId: string,
): JourneyBearerFactory | undefined {
  const peer = executionPeer(c, projectId);
  if (!peer) return undefined;
  const { reportId, bearer, request } = peer;
  const exchange = async (path: string, body: object, authorization?: string) =>
    parseExecution(responseSchema, await request(path, body, authorization));

  return async ({ projectId: createdProject, runId }) => {
    if (createdProject !== projectId) throw refused();
    const scope = { projectId, reportId, journeyRunId: runId };
    const valid = (result: z.infer<typeof responseSchema>) =>
      result.projectId === projectId &&
      result.reportId === reportId &&
      result.journeyRunId === runId &&
      result.expiresAt > Date.now() &&
      result.expiresAt <= result.deadline;
    let current = await exchange(
      "/web/report-run-lease",
      scope,
      await bearer(),
    );
    if (!current.lease || !valid(current)) throw refused();
    const { lease, deadline } = current;
    let renewing: Promise<typeof current> | undefined;
    // The server checks live membership and the accepted run on renewal. The lease
    // and its bearer stay in this runner and can never authorize another launch.
    return async () => {
      if (Date.now() >= deadline) throw refused();
      if (
        current.expiresAt - Date.now() > 5_000 ||
        current.expiresAt === deadline
      )
        return current.token;
      renewing ??= exchange("/web/report-run-lease/renew", { lease })
        .then((next) => {
          if (
            !valid(next) ||
            next.deadline !== deadline ||
            (next.lease && next.lease !== lease)
          )
            throw refused();
          current = next;
          return next;
        })
        .finally(() => {
          renewing = undefined;
        });
      const next = await renewing;
      if (next.expiresAt <= Date.now()) throw refused();
      return next.token;
    };
  };
}

const protocolToken = z.object({
  projectId: z.string(),
  reportId: z.string(),
  conformanceRunId: z.string(),
  token: z.string().min(1),
  expiresAt: z.number().int().positive(),
});
// Protocol suite execution is capped at five minutes. The runner can persist results for one more minute.
const MAX_PROTOCOL_CREDENTIAL_MS = 6 * 60_000;

/** Bind the protocol worker to one already-created run. Its credential never goes to the host or App. */
export function reportConformanceTokenForRequest(
  c: Context,
  projectId: string,
) {
  const peer = executionPeer(c, projectId);
  if (!peer) return undefined;
  return async (conformanceRunId: string) => {
    const scope = { projectId, reportId: peer.reportId, conformanceRunId };
    const result = parseExecution(
      protocolToken,
      await peer.request(
        "/web/report-conformance-token",
        scope,
        await peer.bearer(),
      ),
    );
    const now = Date.now();
    if (
      result.projectId !== projectId ||
      result.reportId !== peer.reportId ||
      result.conformanceRunId !== conformanceRunId ||
      result.expiresAt <= now ||
      result.expiresAt > now + MAX_PROTOCOL_CREDENTIAL_MS
    )
      throw refused();
    return result.token;
  };
}
