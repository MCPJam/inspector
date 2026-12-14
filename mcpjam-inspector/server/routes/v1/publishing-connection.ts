import type { Context } from "hono";
import { makeFunctionReference } from "convex/server";
import { z } from "zod";
import type { PublishingPackTool } from "@mcpjam/sdk";
import type {
  PlatformDirectorySubmission,
  PlatformReviewerAttempt,
} from "@mcpjam/sdk/platform";
import { stableStringifyJson } from "@mcpjam/sdk/widget-runtime";
import {
  toolsListSchema,
  runEphemeralConnection,
  authorizeServer,
} from "../web/auth.js";
import { listTools } from "../../utils/route-handlers.js";
import { refuseMockServer } from "../../utils/mock-servers.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import {
  packInvalid,
  sha256,
  type PublishingPackStore,
} from "./publishing-pack-store.js";

export async function resolvePublishingConnection(
  c: Context,
  store: PublishingPackStore,
  row: PlatformDirectorySubmission,
) {
  const serverId = row.serverId;
  if (!serverId)
    throw packInvalid(
      "Select a saved remote server to generate its publishing pack.",
    );
  const { projectId } = store.scope;
  const [token, attempts] = await Promise.all([
    getConvexBearerForRequest(c),
    store.convex.query(
      makeFunctionReference<"query">(
        "directoryReviewerAttempts:listDirectoryReviewerAttempts",
      ),
      { submissionId: row.id, limit: 1 },
    ) as Promise<PlatformReviewerAttempt[]>,
  ]);
  const account = attempts?.[0]?.reviewerAccountId;
  const auth = await authorizeServer(
    c,
    token,
    projectId,
    serverId,
    account ? { connectionId: account } : undefined,
  );
  refuseMockServer(
    auth,
    "Select a saved remote MCP server for this publishing pack.",
  );
  const config = auth.serverConfig;
  const endpoint = config.url;
  if (!endpoint || config.transportType !== "http")
    throw packInvalid("Select a public HTTPS MCP endpoint.");
  if (!URL.canParse(endpoint))
    throw packInvalid("Select a valid HTTPS MCP endpoint.");
  const url = new URL(endpoint);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    Array.from(url.searchParams.keys()).some((k) =>
      /token|pass|secret|key|sig|auth|code/i.test(k),
    )
  )
    throw packInvalid(
      "Choose an HTTPS endpoint without credentials in its URL.",
    );
  const authMode = config.useXaa
    ? "xaa"
    : config.useOAuth || auth.oauthAccessToken
      ? "oauth"
      : config.authMethod === "bearer" || config.hasHeaders
        ? "bearer"
        : (config.authMethod ?? "auto");
  const selected = account ?? auth.oauthCredentialId;
  const connectionFingerprint = sha256(
    Buffer.from(
      stableStringifyJson({
        serverId,
        account: selected,
        mode: authMode,
        scope: config.oauthScopes,
        registration: config.registrationMode,
        credentialConfig: config.credentialConfigurationId,
      }),
    ),
  );
  return {
    serverId,
    projectId,
    attempts,
    config,
    url,
    endpoint,
    authMode,
    selected,
    connectionFingerprint,
  };
}

export function listPublishingTools(
  c: Context,
  {
    projectId,
    serverId,
    selected,
  }: Awaited<ReturnType<typeof resolvePublishingConnection>>,
) {
  return runEphemeralConnection(
    c,
    { projectId, serverId, ...(selected && { connectionId: selected }) },
    toolsListSchema.extend({ connectionId: z.string().optional() }),
    async (manager, body) => {
      const all: PublishingPackTool[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await listTools(manager, {
          serverId: body.serverId,
          cursor,
        });
        for (const t of page.tools) {
          all.push({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            outputSchema: t.outputSchema,
            annotations: t.annotations,
          });
        }
        cursor = page.nextCursor;
        if (
          all.length > 2000 ||
          (cursor && seen.has(cursor)) ||
          seen.size >= 100
        )
          throw packInvalid("The tool catalog could not be read completely.");
        if (cursor) seen.add(cursor);
      } while (cursor);
      return all.sort((a, b) => a.name.localeCompare(b.name));
    },
    { timeoutMs: 20000 },
  );
}

export function publishingCatalogHash(tools: PublishingPackTool[]) {
  return sha256(Buffer.from(stableStringifyJson(tools)));
}
