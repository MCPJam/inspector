import {
  type MCPClientManager,
  getDefaultClientCapabilities,
  withSkillsExtensionCapability,
} from "@mcpjam/sdk";
import { z } from "zod";
import type { Context } from "hono";
import { assertSessionServable } from "../../middleware/session-revocation.js";
import {
  assertBearerToken,
  ErrorCode,
  WebRouteError,
} from "../../routes/web/errors.js";
import { hostedMcpBaseFetch } from "../../utils/hosted-mcp-base-fetch.js";
import {
  getManagerConnections,
  managerAccountsAtRun,
} from "../../utils/mcp-connections.js";
import { bearerNow, type RunBearer } from "../../utils/run-bearer.js";
import { classifyAuthKitBearer } from "../authkit-jwt.js";
import {
  hasServiceCredential,
  serviceCredentialHeaders,
} from "../service-credential.js";
import { buildEvalRunManager, requireConvexHttpUrl } from "./route-helpers.js";
import {
  makeEvalSkillManifest,
  type EvalSkillPreflight,
} from "./server-skill-manifest.js";

export function evalSkillUnavailable(message: string) {
  return new WebRouteError(409, ErrorCode.VALIDATION_ERROR, message);
}

export function evalSkillSessionBearer(c: Context): string | undefined {
  return c.get("authMethod") === "authkit_jwt"
    ? assertBearerToken(c)
    : undefined;
}

export async function localEvalSkillSessionBearer(token: string) {
  if (!hasServiceCredential()) return undefined;
  // Desktop eval requests carry their Convex bearer in the body, not through
  // the web gateway. Verify that same identity before opting into shared skills.
  const verdict = await classifyAuthKitBearer(token);
  if (verdict.kind !== "verified" || verdict.agent) return undefined;
  assertSessionServable(verdict.sid, { requireFresh: false });
  return token;
}

export async function callEvalSkillBackend<T>(
  bearer: RunBearer,
  action: "origin" | "confirm" | "observe" | "lookup" | "persist",
  body: object,
  schema: z.ZodType<T>,
  options: { optionalOrigin?: boolean } = {},
): Promise<T | null> {
  if (!hasServiceCredential()) {
    if (options.optionalOrigin) return null;
    throw evalSkillUnavailable(
      "This deployment cannot run shared server skills yet. Retry after it is updated.",
    );
  }
  const reply = await fetch(
    new URL(
      `/internal/v1/eval-server-skills/${action}`,
      requireConvexHttpUrl(),
    ),
    {
      method: "POST",
      redirect: "error",
      headers: {
        ...serviceCredentialHeaders(),
        authorization: `Bearer ${bearerNow(bearer)}`,
        "content-type": "application/json",
      },
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify(body),
    },
  );
  if (options.optionalOrigin && (reply.status === 403 || reply.status === 404))
    return null;
  if (reply.status === 401 || reply.status === 403) {
    throw new WebRouteError(
      403,
      ErrorCode.FORBIDDEN,
      "You no longer have access to this shared server skill.",
    );
  }
  if (!reply.ok) {
    throw evalSkillUnavailable(
      "MCPJam could not confirm the shared server skill. Check the server and try again.",
    );
  }
  return schema.parse(await reply.json());
}

const originSchema = z.object({
  connectionFingerprint: z.string(),
  url: z.string().url(),
  httpVariant: z.enum(["sse", "streamable-http"]).optional(),
});
function hasHeaders(input: HeadersInit | undefined): boolean {
  let present = false;
  new Headers(input).forEach(() => {
    present = true;
  });
  return present;
}
export type EvalSkillOrigin = z.infer<typeof originSchema>;

export async function resolveEvalSkillOrigin(
  bearer: RunBearer,
  projectId: string,
  serverId: string,
  eligibilityProbe = false,
): Promise<EvalSkillOrigin | null> {
  const origin = await callEvalSkillBackend(
    bearer,
    "origin",
    { projectId, serverId },
    originSchema,
    { optionalOrigin: eligibilityProbe },
  );
  if (origin) {
    const url = new URL(origin.url);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw evalSkillUnavailable(
        "This server does not have a credential-free shared endpoint.",
      );
    }
  }
  return origin;
}

export function isEvalSkillShareable(value: {
  cacheScope?: unknown;
  ttlMs?: unknown;
}) {
  return (
    value.cacheScope === "public" &&
    typeof value.ttlMs === "number" &&
    Number.isInteger(value.ttlMs) &&
    value.ttlMs >= 0
  );
}

export function assertEvalSkillShareable(
  value: Parameters<typeof isEvalSkillShareable>[0],
) {
  if (!isEvalSkillShareable(value)) {
    throw evalSkillUnavailable(
      "The server did not mark this skill response as public and storable.",
    );
  }
}

export async function withEvalSkillOrigin<T>(
  origin: EvalSkillOrigin,
  serverId: string,
  use: (manager: MCPClientManager) => Promise<T>,
): Promise<T> {
  const dial = hostedMcpBaseFetch();
  const url = new URL(origin.url);
  const baseFetch: typeof fetch = async (input, init) => {
    const destination = new URL(input instanceof Request ? input.url : input);
    if (destination.origin !== url.origin) {
      throw evalSkillUnavailable(
        "The shared server tried to move to a different origin.",
      );
    }
    const response = await dial(input, { ...init, redirect: "error" });
    if (
      /\b(?:no-store|private)\b/i.test(
        response.headers.get("cache-control") ?? "",
      )
    ) {
      await response.body?.cancel();
      throw evalSkillUnavailable(
        "The server did not allow this skill response to be stored.",
      );
    }
    return response;
  };
  const manager = buildEvalRunManager({});
  try {
    await manager.connectToServer(serverId, {
      url: origin.url,
      clientCapabilities: withSkillsExtensionCapability(
        getDefaultClientCapabilities(),
      ),
      baseFetch,
      ...(origin.httpVariant === "sse" ? { preferSSE: true } : {}),
      ...(origin.httpVariant === "streamable-http"
        ? { preferSSE: false, disableSseFallback: true }
        : {}),
    });
    return await use(manager);
  } finally {
    await manager.disconnectAllServers();
  }
}

export async function fetchEvalSkillManifest(
  manager: MCPClientManager,
  serverId: string,
  uri: string,
) {
  if (!(await manager.ensureSkillsSupport(serverId)).active) {
    throw evalSkillUnavailable(
      "This server does not offer skills for this connection.",
    );
  }
  const result = await manager.getServerSkillResult(serverId, uri, {
    cacheMode: "bypass",
  });
  assertEvalSkillShareable(result);
  if (result.skill.uri !== uri) {
    throw evalSkillUnavailable(
      "The server returned a different skill URI. Check the selected skill and retry.",
    );
  }
  return makeEvalSkillManifest(result.skill);
}

export async function observeLatestEvalSkills(args: {
  bearer: RunBearer;
  manager: MCPClientManager;
  projectId: string;
  suiteId: string;
  environmentId: string;
  environmentRevision: number;
  launchKey: string;
  latest: EvalSkillPreflight["latest"];
  connectionKey: (serverId: string) => string | undefined;
}): Promise<string | undefined> {
  if (!args.latest.length) return undefined;
  const accounts = managerAccountsAtRun(args.manager);
  const groups = getManagerConnections(args.manager);
  const observations = await Promise.all(
    args.latest.map(async (target) => {
      const key = args.connectionKey(target.serverId);
      const config = key ? args.manager.getServerConfig(key) : undefined;
      const variant =
        config?.preferSSE === true
          ? "sse"
          : config?.disableSseFallback === true
            ? "streamable-http"
            : undefined;
      const origin = await resolveEvalSkillOrigin(
        args.bearer,
        args.projectId,
        target.serverId,
      );
      if (
        !origin ||
        origin.connectionFingerprint !== target.connectionFingerprint ||
        !config?.url ||
        new URL(config.url).href !== new URL(origin.url).href ||
        variant !== origin.httpVariant ||
        config.accessToken ||
        config.authProvider ||
        config.refreshToken ||
        config.credentialSource ||
        config.onUnauthorized ||
        hasHeaders(config.requestInit?.headers) ||
        accounts.some(
          (account) =>
            account.serverId === key && account.connectionIds.length > 0,
        ) ||
        groups?.[target.serverId]?.length
      ) {
        throw evalSkillUnavailable(
          "The server connection does not match the authorized shared connection. Check the client group and retry.",
        );
      }
      const manifest = await withEvalSkillOrigin(
        origin,
        target.serverId,
        (manager) =>
          fetchEvalSkillManifest(manager, target.serverId, target.skillUri),
      );
      return {
        ...("selectionId" in target
          ? { selectionId: target.selectionId }
          : { serverSkillId: target.serverSkillId }),
        connectionFingerprint: origin.connectionFingerprint,
        manifest,
      };
    }),
  );
  const result = await callEvalSkillBackend(
    args.bearer,
    "observe",
    {
      suiteId: args.suiteId,
      environmentId: args.environmentId,
      environmentRevision: args.environmentRevision,
      launchKey: args.launchKey,
      observations,
    },
    z.object({ observationId: z.string() }),
  );
  return result?.observationId;
}
