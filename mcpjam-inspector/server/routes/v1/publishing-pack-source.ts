import type { Context } from "hono";
import { makeFunctionReference } from "convex/server";
import {
  generatePublishingDraft,
  inspectPublishingPlugin,
  proposedPublishingVersion,
  type PublishingPackDraft,
  type PublishingPackPlugin,
  type PublishingPackTool,
  type PublishingPackListing,
} from "@mcpjam/sdk";
import type { PlatformDirectorySubmission } from "@mcpjam/sdk/platform";
import {
  listPublishingTools,
  publishingCatalogHash,
  resolvePublishingConnection,
} from "./publishing-connection.js";
import {
  artifactBytes,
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
  let packageChanged = false;
  for (const [field, keys] of Object.entries(fields)) {
    if (draft.editedFields.includes(field)) continue;
    const value = keys
      .map((k) => row.answers.find((a) => a.key === k)?.value)
      .find((v) => typeof v === "string" && v.trim());
    if (
      typeof value === "string" &&
      value !== draft.listing[field as keyof PublishingPackListing]
    ) {
      Object.assign(draft.listing, { [field]: value });
      packageChanged ||= field !== "reviewerInstructions";
    }
  }
  // Saved answers change the uploaded package, so they get a new version the
  // same way an explicit edit does.
  if (
    draft.plugin &&
    packageChanged &&
    !draft.editedFields.includes("version") &&
    draft.listing.version === draft.plugin.version
  ) {
    const bumped = proposedPublishingVersion(draft.plugin.version);
    if (bumped) draft.listing.version = bumped;
  }
}

export async function discoverPublishingDraft(
  c: Context,
  store: PublishingPackStore,
  row: PlatformDirectorySubmission,
  previous: PublishingPackDraft | null,
) {
  const connection = await resolvePublishingConnection(c, store, row);
  const {
    attempts,
    config,
    url,
    endpoint,
    authMode,
    selected,
    connectionFingerprint,
  } = connection;
  const [{ evidence, update }, plugin] = await Promise.all([
    packEvidence(c, previous, attempts?.[0]),
    readOriginalPlugin(store, row, previous, endpoint, c.req.raw.signal),
  ]);
  let tools: PublishingPackTool[] = [];
  let discovered = false;
  try {
    tools = await listPublishingTools(c, connection);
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
  const revision = publishingCatalogHash(tools);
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
    row.answers,
  );
  fillSavedAnswers(draft, row);
  return draft;
}
