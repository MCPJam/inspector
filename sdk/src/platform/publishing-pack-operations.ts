import { toSelectedProjectInfo } from "./operation-support.js";
import { z } from "zod";
import {
  resolveScope,
  submissionInput,
  SUBMISSION_PERMALINK,
} from "./directory-submission-operation-support.js";
import { publishingPackEditsSchema } from "./publishing-pack-input.js";
import type { PlatformOperationContext } from "./operations.js";
const revision = z.number().int().min(1);
const versioned = submissionInput.extend({
  expectedRevision: z.number().int().min(0),
});
const editing = versioned.extend({ edits: publishingPackEditsSchema });
const saving = versioned.extend({ idempotencyKey: z.string().min(1).max(200) });
const history = submissionInput.extend({
  before: revision.optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
const comparing = submissionInput.extend({
  from: revision.optional(),
  to: revision.optional(),
});
const downloading = submissionInput.extend({
  number: revision,
  kind: z.enum(["pack", "plugin"]),
});

export const getPublishingPackOperation = {
  name: "get_publishing_pack" as const,
  title: "Read a publishing draft",
  description:
    "Read the current editable draft, its revision, and the gaps for a marketplace submission.",
  readOnly: true,
  permalink: SUBMISSION_PERMALINK,
  inputSchema: submissionInput,
  async execute(
    input: z.infer<typeof submissionInput>,
    context: PlatformOperationContext
  ) {
    const { client, scope, signal, project } = await resolveScope(
      input,
      context
    );
    const result = await client.getPublishingPack(scope, { signal });
    return {
      ...result,
      project: toSelectedProjectInfo(project),
      submissionId: scope.submissionId,
    };
  },
};

export const generatePublishingPackOperation = {
  name: "generate_publishing_pack" as const,
  title: "Generate a publishing pack",
  description:
    "Discover tools using the saved server connection and draft marketplace listing and reviewer cases. Regeneration keeps publisher edits.",
  readOnly: false,
  risk: "none" as const,
  permalink: SUBMISSION_PERMALINK,
  inputSchema: versioned,
  async execute(
    input: z.infer<typeof versioned>,
    context: PlatformOperationContext
  ) {
    const { client, scope, signal, project } = await resolveScope(
      input,
      context
    );
    const result = await client.generatePublishingPack(
      { ...scope, expectedRevision: input.expectedRevision },
      { signal }
    );
    return {
      ...result,
      project: toSelectedProjectInfo(project),
      submissionId: scope.submissionId,
    };
  },
};

export const updatePublishingPackOperation = {
  name: "update_publishing_pack" as const,
  title: "Edit a publishing pack",
  description:
    "Save listing edits, review cases, or approved media for the version of the draft you read.",
  readOnly: false,
  risk: "none" as const,
  permalink: SUBMISSION_PERMALINK,
  inputSchema: editing,
  async execute(
    input: z.infer<typeof editing>,
    context: PlatformOperationContext
  ) {
    const { client, scope, signal, project } = await resolveScope(
      input,
      context
    );
    const result = await client.updatePublishingPack(
      {
        ...scope,
        expectedRevision: input.expectedRevision,
        edits: input.edits,
      },
      { signal }
    );
    return {
      ...result,
      project: toSelectedProjectInfo(project),
      submissionId: scope.submissionId,
    };
  },
};

export const verifyPublishingPackVideoOperation = {
  name: "verify_publishing_pack_video" as const,
  title: "Verify a reviewer video link",
  description:
    "Check the saved demo URL from a signed-out session and record its playback evidence.",
  readOnly: false,
  risk: "none" as const,
  permalink: SUBMISSION_PERMALINK,
  inputSchema: versioned,
  async execute(
    input: z.infer<typeof versioned>,
    context: PlatformOperationContext
  ) {
    const { client, scope, signal, project } = await resolveScope(
      input,
      context
    );
    const result = await client.verifyPublishingPackVideo(
      { ...scope, expectedRevision: input.expectedRevision },
      { signal }
    );
    return {
      ...result,
      project: toSelectedProjectInfo(project),
      submissionId: scope.submissionId,
    };
  },
};

export const savePublishingPackRevisionOperation = {
  name: "save_publishing_pack_revision" as const,
  title: "Save a publishing pack revision",
  description:
    "Freeze the current draft and its files. Reuse the idempotency key to recover the same revision on retry.",
  readOnly: false,
  risk: "none" as const,
  permalink: SUBMISSION_PERMALINK,
  inputSchema: saving,
  async execute(
    input: z.infer<typeof saving>,
    context: PlatformOperationContext
  ) {
    const { client, scope, signal, project } = await resolveScope(
      input,
      context
    );
    const result = await client.savePublishingPackRevision(
      {
        ...scope,
        expectedRevision: input.expectedRevision,
        idempotencyKey: input.idempotencyKey,
      },
      { signal }
    );
    return {
      ...result,
      project: toSelectedProjectInfo(project),
      submissionId: scope.submissionId,
    };
  },
};

export const listPublishingPackRevisionsOperation = {
  name: "list_publishing_pack_revisions" as const,
  title: "List publishing pack revisions",
  description: "List saved revisions and the recorded comparison baseline.",
  readOnly: true,
  permalink: SUBMISSION_PERMALINK,
  inputSchema: history,
  async execute(
    input: z.infer<typeof history>,
    context: PlatformOperationContext
  ) {
    const { client, scope, signal, project } = await resolveScope(
      input,
      context
    );
    const result = await client.listPublishingPackRevisions(
      { ...scope, before: input.before, limit: input.limit },
      { signal }
    );
    return {
      ...result,
      project: toSelectedProjectInfo(project),
      submissionId: scope.submissionId,
    };
  },
};

export const comparePublishingPackOperation = {
  name: "compare_publishing_pack" as const,
  title: "Compare publishing packs",
  description:
    "Find changed package fields, tools and evidence to rerun. Omit to for the draft, and from for the recorded baseline.",
  readOnly: true,
  permalink: SUBMISSION_PERMALINK,
  inputSchema: comparing,
  async execute(
    input: z.infer<typeof comparing>,
    context: PlatformOperationContext
  ) {
    const { client, scope, signal, project } = await resolveScope(
      input,
      context
    );
    const result = await client.comparePublishingPack(
      { ...scope, from: input.from, to: input.to },
      { signal }
    );
    return {
      ...result,
      project: toSelectedProjectInfo(project),
      submissionId: scope.submissionId,
    };
  },
};

export const downloadPublishingPackOperation = {
  name: "download_publishing_pack" as const,
  title: "Download a publishing pack",
  description:
    "Get the download URL, filename and SHA-256 for an immutable revision artifact. Select pack for the handoff or plugin for the ChatGPT upload ZIP.",
  readOnly: true,
  permalink: SUBMISSION_PERMALINK,
  inputSchema: downloading,
  async execute(
    input: z.infer<typeof downloading>,
    context: PlatformOperationContext
  ) {
    const { client, scope, signal, project } = await resolveScope(
      input,
      context
    );
    const result = await client.downloadPublishingPack(
      { ...scope, number: input.number, kind: input.kind },
      { signal }
    );
    return {
      ...result,
      project: toSelectedProjectInfo(project),
      submissionId: scope.submissionId,
    };
  },
};
