import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  buildPublishingArtifacts,
  comparePublishingDrafts,
  editPublishingDraft,
  publishingPackGaps,
  type PublishingPackDraft,
} from "@mcpjam/sdk";
import { publishingPackEditsSchema } from "@mcpjam/sdk/platform";
import { captureServerEvent } from "../../utils/analytics.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { v1Resource } from "./envelope.js";
import { readJsonObjectBody } from "./adapter.js";
import { createConvexClient } from "./convex-client.js";
import { readSubmission, scopeOf } from "./directory-submissions.js";
import { parseWithSchema, WebRouteError } from "../web/errors.js";
import { resolvePackMedia } from "./publishing-pack-evidence.js";
import {
  sourcePluginBytes,
  discoverPublishingDraft,
} from "./publishing-pack-source.js";
import {
  artifactBytes,
  packConflict,
  packInvalid,
  sha256,
  PublishingPackStore,
} from "./publishing-pack-store.js";
import { translateConvexWriteError } from "./convex-errors.js";
import { verifyPublishingVideo } from "../../services/readiness/publishing-video.js";

const routes = new Hono();
const base = "/projects/:projectId/directory-submissions/:submissionId/packs";
const write = z.strictObject({
  expectedRevision: z.number().int().nonnegative(),
});
const edit = write.extend({ edits: publishingPackEditsSchema });
const save = write.extend({
  idempotencyKey: z.string().trim().min(1).max(200),
});
const n = z.coerce.number().int().positive();
const history = z.strictObject({
  before: n.optional(),
  limit: n.max(100).optional(),
});
const diff = z.strictObject({ from: n.optional(), to: n.optional() });
const dl = z.strictObject({
  kind: z.enum(["pack", "plugin"]).default("pack"),
  checkBinding: z.enum(["true", "false"]).optional(),
});
async function opened(c: Context) {
  const scope = scopeOf(c);
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  return new PublishingPackStore(convex, scope);
}
async function view(
  store: PublishingPackStore,
  row: Awaited<ReturnType<PublishingPackStore["draft"]>>,
) {
  if (!row) return { draft: null, revision: 0, gaps: [] };
  const mediaPreviews = (
    await resolvePackMedia(store.convex, store.scope, row.draft.evidence.media)
  ).map(({ id, url }) => ({ id, url }));
  return { ...row, gaps: publishingPackGaps(row.draft), mediaPreviews };
}
routes.get(base, async (c) => {
  const store = await opened(c);
  return v1Resource(c, await view(store, await store.draft()));
});
routes.post(base + "/generate", async (c) => {
  const { expectedRevision } = parseWithSchema(
    write,
    await readJsonObjectBody(c),
  );
  const store = await opened(c);
  const previous = await store.draft();
  if ((previous?.revision ?? 0) !== expectedRevision)
    throw packConflict(
      "The publishing draft changed. Reload it before regenerating.",
    );
  const submission = await readSubmission(
    store.convex,
    store.scope.projectId,
    store.scope.submissionId,
  );
  const draft = await discoverPublishingDraft(
    c,
    store,
    submission,
    previous?.draft ?? null,
  );
  await checkArchive(store, draft, c.req.raw.signal);
  const updated = await store.put(expectedRevision, draft);
  captureServerEvent(c, "directory_publishing_pack_generated_server", {
    directory: draft.directory,
    revision: updated.revision,
  });
  const rehearsal = draft.evidence.reviewer;
  if (
    rehearsal &&
    rehearsal.runId !== previous?.draft.evidence.reviewer?.runId
  ) {
    captureServerEvent(c, "directory_publishing_pack_rehearsed_server", {
      directory: draft.directory,
      outcome: rehearsal.status,
      proof_scope: rehearsal.scope,
    });
  }
  return v1Resource(c, await view(store, updated));
});

routes.patch(base, async (c) => {
  const { expectedRevision, edits } = parseWithSchema(
    edit,
    await readJsonObjectBody(c),
  );
  const store = await opened(c);
  const { draft } = await store.current(expectedRevision);
  // Inputs address editable copy or known media; callers cannot attest their own results.
  const next = editPublishingDraft(draft, edits);
  if (edits.approvedMediaIds) {
    const approved = new Set(edits.approvedMediaIds);
    if (
      [...approved].some((id) => !draft.evidence.media.some((m) => m.id === id))
    )
      throw packInvalid(
        "Approve a screenshot or recording from this rehearsal.",
      );
    next.evidence = {
      ...next.evidence,
      media: next.evidence.media.map((item) => ({
        ...item,
        approved: approved.has(item.id),
      })),
    };
  }
  let uploadedIcon: Uint8Array | undefined;
  let iconGrantId: string | undefined;
  if (edits.icon) {
    const bytes = Buffer.from(edits.icon.base64, "base64");
    if (
      bytes.byteLength > 1024 * 1024 ||
      bytes.length < 24 ||
      !bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
    )
      throw packInvalid("Choose a PNG icon up to 1 MiB.");
    const receipt = await store.stage("icon", bytes, c.req.raw.signal);
    uploadedIcon = bytes;
    iconGrantId = receipt.grantId;
    const path =
      "assets/publisher-icon-" + receipt.sha256.slice(0, 16) + ".png";
    next.icon = { path, digest: receipt.sha256 };
    next.listing.iconPath = path;
    next.editedFields = Array.from(new Set([...next.editedFields, "iconPath"]));
  }
  await checkArchive(store, next, c.req.raw.signal, uploadedIcon);
  return v1Resource(
    c,
    await view(store, await store.put(expectedRevision, next, iconGrantId)),
  );
});

routes.post(base + "/verify-video", async (c) => {
  const { expectedRevision } = parseWithSchema(
    write,
    await readJsonObjectBody(c),
  );
  const store = await opened(c);
  const { draft } = await store.current(expectedRevision);
  const video = await verifyPublishingVideo(
    draft.listing.demoUrl,
    c.req.raw.signal,
  );
  const next = { ...draft, evidence: { ...draft.evidence, video } };
  return v1Resource(
    c,
    await view(store, await store.put(expectedRevision, next)),
  );
});

/** Missing source/media leaves a named gap in a downloadable draft. Authorization failures still propagate. */
async function optionalArtifact<T>(
  read: () => Promise<T>,
  signal: AbortSignal,
) {
  try {
    return await read();
  } catch (error) {
    if (signal.aborted) throw error;
    const failure =
      error instanceof WebRouteError
        ? error
        : translateConvexWriteError(error, { resource: "Publishing file" });
    if (
      [404, 409, 410].includes(failure.status) ||
      (error instanceof TypeError && error.message === "fetch failed")
    )
      return undefined;
    throw failure;
  }
}

async function checkArchive(
  store: PublishingPackStore,
  draft: PublishingPackDraft,
  signal: AbortSignal,
  uploadedIcon?: Uint8Array,
) {
  if (draft.directory !== "openai") return;
  // Replace old archive observations only after grading the exact candidate bytes.
  draft.evidence.checks = draft.evidence.checks.filter(
    (check) =>
      !check.id.startsWith("archive.") && !check.id.startsWith("package."),
  );
  const { gaps } = await buildFiles(store, draft, signal, {
    uploadedIcon,
    validateOnly: true,
  });
  for (const gap of gaps.filter((item) =>
    /^(archive|package)\./.test(item.id),
  )) {
    draft.evidence.checks.push({ ...gap, title: "ChatGPT upload ZIP" });
  }
}
async function buildFiles(
  store: PublishingPackStore,
  draft: PublishingPackDraft,
  signal: AbortSignal,
  options: { uploadedIcon?: Uint8Array; validateOnly?: boolean } = {},
) {
  const [sourcePluginZip, icon, mediaLinks] = await Promise.all([
    draft.plugin?.sourceVersionId
      ? optionalArtifact(
          () =>
            sourcePluginBytes(store, draft.plugin!.sourceVersionId!, signal),
          signal,
        )
      : undefined,
    options.uploadedIcon || !draft.icon
      ? undefined
      : optionalArtifact(() => store.icon(), signal),
    options.validateOnly
      ? []
      : resolvePackMedia(
          store.convex,
          store.scope,
          draft.evidence.media.filter((m) => m.approved),
        ),
  ]);
  const media: { id: string; bytes: Uint8Array }[] = [];
  let total = 0;
  for (const link of mediaLinks) {
    const bytes = await optionalArtifact(
      () =>
        artifactBytes(
          link.url,
          Math.min(32 * 1024 * 1024, 96 * 1024 * 1024 - total),
          signal,
        ),
      signal,
    );
    if (!bytes) continue;
    if (sha256(bytes) !== link.sha256)
      throw packConflict("The rehearsal media changed. Regenerate this draft.");
    total += bytes.length;
    media.push({ id: link.id, bytes });
  }
  const bytes =
    options.uploadedIcon ??
    (icon
      ? await optionalArtifact(
          () => artifactBytes(icon.url, 1024 * 1024, signal),
          signal,
        )
      : undefined);
  if (icon && bytes && sha256(bytes) !== icon.sha256)
    throw packConflict("The draft icon changed. Reload before saving.");
  return buildPublishingArtifacts(draft, {
    sourcePluginZip,
    media,
    ...(bytes && {
      icon: { bytes, path: draft.icon?.path ?? draft.listing.iconPath },
    }),
  });
}
routes.post(base + "/revisions", async (c) => {
  const { expectedRevision, idempotencyKey } = parseWithSchema(
    save,
    await readJsonObjectBody(c),
  );
  const store = await opened(c);
  const replay = await store.find(idempotencyKey, expectedRevision);
  if (replay) return v1Resource(c, replay);
  const { draft } = await store.current(expectedRevision);
  const signal = c.req.raw.signal;
  const { packZip, pluginZip } = await buildFiles(store, draft, signal);
  const [pack, plugin] = await Promise.all([
    store.stage("pack", packZip, signal),
    pluginZip ? store.stage("plugin", pluginZip, signal) : undefined,
  ]);
  return v1Resource(
    c,
    await store.save(expectedRevision, idempotencyKey, pack, plugin),
    201,
  );
});
routes.get(base + "/revisions", async (c) => {
  const { before, limit } = parseWithSchema(history, c.req.query());
  return v1Resource(c, await (await opened(c)).history(before, limit));
});
routes.get(base + "/compare", async (c) => {
  const { from, to } = parseWithSchema(diff, c.req.query());
  const store = await opened(c);
  const saved = to ? await store.get(to) : null;
  const target = saved ?? (await store.current());
  const baseline = from
    ? { number: from, label: "Selected revision" }
    : saved
      ? saved.baseline
      : (await store.history(undefined, 1)).baseline;
  if (!baseline) return v1Resource(c, { baseline: null, comparison: null });
  return v1Resource(c, {
    baseline,
    comparison: comparePublishingDrafts(
      (await store.get(baseline.number)).draft,
      target.draft,
    ),
  });
});
routes.get(base + "/revisions/:number/download", async (c) => {
  const number = parseWithSchema(n, c.req.param("number"));
  const { kind, checkBinding } = parseWithSchema(dl, c.req.query());
  const store = await opened(c);
  const result = await store.download(number, kind);
  if (kind === "plugin" && checkBinding === "true") {
    const { projectId, submissionId } = store.scope;
    const { pluginVersionId } = await readSubmission(
      store.convex,
      projectId,
      submissionId,
    );
    if (pluginVersionId) {
      const bound = await optionalArtifact(
        () => sourcePluginBytes(store, pluginVersionId, c.req.raw.signal),
        c.req.raw.signal,
      );
      if (bound && sha256(bound) === result.sha256)
        result.boundPluginVersionId = pluginVersionId;
    }
  }
  captureServerEvent(c, "directory_publishing_pack_exported_server", {
    artifact_kind: kind,
    revision: number,
  });
  return v1Resource(c, result);
});
export default routes;
