import type { Context } from "hono";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { requireConvexHttpUrl } from "../evals/route-helpers.js";
import { serviceCredentialHeaders } from "../service-credential.js";
import type { ConformanceAutofillPreview } from "../../../shared/conformance-autofill-preview.js";
import type {
  AutofillCorrection,
  AutofillHistory,
  AutofillSuggestion,
  ConformanceAutofillPlan,
} from "../../../shared/conformance-autofill.js";
import type { ProtocolVersionPin } from "../../../shared/conformance-settings.js";

export interface Scope {
  projectId: string;
  serverId?: string;
  connectionId?: string;
  authorizedAt?: number;
  serverUpdatedAt?: number;
}
export type Source = "agent" | "inspector";
export interface Draft extends ConformanceAutofillPlan {
  scope: Scope;
  source: Source;
  serverName: string;
  version: ProtocolVersionPin;
  suites: string[];
  fingerprint: string;
  suggestions: AutofillSuggestion[];
  corrections: AutofillCorrection[];
  runTimeoutSeconds?: number;
  eventCheckIds?: string[];
  local: boolean;
}

interface Replies {
  context: { history: AutofillHistory[]; corrections: AutofillCorrection[] };
  generate: {
    suggestions: AutofillSuggestion[];
    lookups: { toolName: string; arguments: Record<string, unknown> }[];
  };
  prepare: { planId: string; expiresAt: number };
  review: Scope & {
    draft: string;
    status: ConformanceAutofillPreview["status"];
    expiresAt: number;
  };
  decide: { ok: true };
  correct: { ok: true };
  claim: { draft: string; replayed: boolean };
}
export function invalid(message: string): never {
  throw new WebRouteError(400, ErrorCode.VALIDATION_ERROR, message);
}
export function stale(): never {
  throw new WebRouteError(
    409,
    ErrorCode.CONFLICT,
    "The server, account or inputs changed. Autofill again and review the new inputs.",
  );
}

export interface Backend {
  token: string;
  post<K extends keyof Replies>(op: K, body: object): Promise<Replies[K]>;
}

export async function backendFor(
  c: Context,
  local: boolean,
  body: Record<string, unknown>,
): Promise<Backend> {
  const token = local
    ? body.convexAuthToken
    : await getConvexBearerForRequest(c);
  if (typeof token !== "string" || !token.trim())
    throw new WebRouteError(
      401,
      ErrorCode.UNAUTHORIZED,
      "Sign in to MCPJam to autofill inputs.",
    );
  return {
    token,
    async post<K extends keyof Replies>(
      op: K,
      data: object,
    ): Promise<Replies[K]> {
      const response = await fetch(
        `${requireConvexHttpUrl()}/conformance-autofill/v1/${op}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
            ...(!local ? serviceCredentialHeaders() : {}),
          },
          redirect: "error",
          signal: AbortSignal.any([
            c.req.raw.signal,
            AbortSignal.timeout(45_000),
          ]),
          body: JSON.stringify(data),
        },
      );
      if (!response.ok) {
        const status = response.status;
        const code =
          status === 401
            ? ErrorCode.UNAUTHORIZED
            : status === 403
              ? ErrorCode.FORBIDDEN
              : status === 404
                ? ErrorCode.NOT_FOUND
                : status === 409
                  ? ErrorCode.CONFLICT
                  : status === 429
                    ? ErrorCode.RATE_LIMITED
                    : status >= 500
                      ? ErrorCode.SERVER_UNREACHABLE
                      : ErrorCode.VALIDATION_ERROR;
        throw new WebRouteError(
          status,
          code,
          status === 409
            ? "This preview expired or the account changed. Autofill again to review the new inputs."
            : status === 429
              ? "Autofill reached its limit. Try again later."
              : "Autofill is unavailable. Your existing inputs have been preserved.",
        );
      }
      return response.json();
    },
  };
}
