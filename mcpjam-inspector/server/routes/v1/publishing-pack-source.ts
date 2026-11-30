import type { Context } from "hono";
import { makeFunctionReference } from "convex/server";
import { z } from "zod";
import {
  generatePublishingDraft,
  inspectPublishingPlugin,
  type PublishingPackDraft,
  type PublishingPackPlugin,
  type PublishingPackTool,
  type PublishingPackListing,
} from "@mcpjam/sdk";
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
  artifactBytes,
  packConflict,
  packInvalid,
  sha256,
  PublishingPackStore,
} from "./publishing-pack-store.js";
import { packEvidence } from "./publishing-pack-evidence.js";

export async function sourcePluginBytes(
  store: PublishingPackStore,
  version: string,
  signal: AbortSignal,
) {
  const { url }: { url: string } = await store.convex.query(
    makeFunctionReference<"query">("plugins:getBundleDownloadUrl"),
    { pluginVersionId: version },
  );
  return artifactBytes(url, 32 * 1024 * 1024, signal);
}

async function readOriginalPlugin(
  store: PublishingPackStore,
  row: PlatformDirectorySubmission,
  prior: PublishingPackDraft | null,
  endpoint: string,
  signal: AbortSignal,
): Promise<PublishingPackPlugin | undefined> {
  if (row.directory !== "openai" || !row.pluginVersionId) return undefined;
  if (row.pluginVersionId === prior?.plugin?.sourceVersionId)
    return prior.plugin;
  const bytes = await sourcePluginBytes(store, row.pluginVersionId, signal);
  // Rehearsing a generated ZIP binds that exact file to the submission. It is
  // an output of this draft, and cannot become a new imported release on refresh.
  const hash = sha256(bytes);
  if (prior) {
    let before: number | undefined;
    do {
      const page = await store.history(before, 100);
      if (page.revisions.some((r) => r.pluginSha256 === hash))
        return prior.plugin;
      before = page.nextBefore ?? undefined;
    } while (before !== undefined);
  }
  try {
    return {
      ...(await inspectPublishingPlugin(bytes, endpoint)),
      sourceVersionId: row.pluginVersionId,
    };
  } catch {
    throw packInvalid(
      "The imported ZIP could not be opened. Choose a valid plugin version or upload the source folder again.",
    );
  }
}

function fillSavedAnswers(
  draft: PublishingPackDraft,
  row: PlatformDirectorySubmission,
) {
  const fields: Partial<Record<keyof PublishingPackListing, string[]>> = {
    displayName:
      row.directory === "openai" ? ["listing.displayName"] : ["listing.name"],
    subtitle: ["listing.shortDescription", "listing.oneLiner"],
    description: ["listing.description"],
    publisher: ["listing.developer", "listing.authorName"],
    websiteUrl: ["listing.website", "company.website", "listing.authorUrl"],
    supportUrl: ["listing.support"],
    privacyUrl: ["listing.privacyPolicy", "listing.privacyPolicyUrl"],
    termsUrl: ["listing.terms"],
    releaseNotes: ["reviewer.releaseNotes"],
    demoUrl: ["reviewer.demoRecordingUrl"],
    reviewerInstructions: ["reviewer.signInSteps", "testLaunch.instructions"],
  };
  for (const [field, keys] of Object.entries(fields)) {
    if (draft.editedFields.includes(field)) continue;
    const value = keys
      .map((k) => row.answers.find((a) => a.key === k)?.value)
      .find((v) => typeof v === "string" && v.trim());
    if (typeof value === "string")
      Object.assign(draft.listing, { [field]: value });
  }
}

export async function discoverPublishingDraft(
  c: Context,
  store: PublishingPackStore,
  row: PlatformDirectorySubmission,
  previous: PublishingPackDraft | null,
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
        : (config.authMethod ?? "unknown");
  const selected = account ?? auth.oauthCredentialId;
  const [{ evidence, update }, plugin] = await Promise.all([
    packEvidence(c, previous, attempts?.[0]),
    readOriginalPlugin(store, row, previous, endpoint, c.req.raw.signal),
  ]);
  let tools: PublishingPackTool[] = [];
  let discovered = false;
  try {
    tools = await runEphemeralConnection(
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
    discovered = true;
  } catch (error) {
    if (c.req.raw.signal.aborted) throw error;
  }
  evidence.checks.push({
    id: "server.discovery",
    title: "Tools on the selected connection",
    status: discovered ? "passed" : "unverified",
    observation: discovered
      ? `Discovered ${tools.length} tools.`
      : "The selected connection could not return a complete tool catalog.",
    nextAction: "Reconnect the intended account, then regenerate the draft.",
  });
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
  const revision = sha256(Buffer.from(stableStringifyJson(tools)));
  const draft = generatePublishingDraft(
    {
      directory: row.directory,
      submissionMode: update ? "update" : "initial",
      server: {
        name: config.name || url.hostname,
        url: endpoint,
        authentication:
          authMode === "auto" && discovered && !selected
            ? "anonymous"
            : authMode,
        connectionFingerprint,
        revision,
        tools,
      },
      plugin,
      evidence,
    },
    previous ?? undefined,
  );
  fillSavedAnswers(draft, row);
  return draft;
}
