import { DirectorySubmissionClient } from "./directory-submission-client.js";
import { directorySubmissionsPath } from "./directory-submission-types.js";
import type {
  PublishingPackDraft,
  PublishingPackEdits,
  PublishingPackComparison,
  PublishingPackGap,
} from "../directory-readiness/publishing-pack/types.js";

type Scope = { projectId: string; submissionId: string };
type Options = { signal?: AbortSignal };
type Versioned = Scope & { expectedRevision: number };
export type PlatformPublishingPackEdits = PublishingPackEdits & {
  approvedMediaIds?: string[];
  icon?: { filename: string; base64: string };
};
export interface PlatformPublishingPackView {
  draft: PublishingPackDraft | null;
  revision: number;
  updatedAt?: number;
  gaps: PublishingPackGap[];
  mediaPreviews?: { id: string; url: string }[];
}
export interface PlatformPublishingPackRevision {
  number: number;
  draftRevision: number;
  createdAt: number;
  packSha256: string;
  pluginSha256?: string;
}
export type PublishingPackBaseline = { number: number; label: string };
export type PlatformPublishingPackHistory = {
  revisions: PlatformPublishingPackRevision[];
  baseline: PublishingPackBaseline | null;
  nextBefore?: number | null;
};
export type PlatformPublishingPackDiff = {
  baseline: PublishingPackBaseline | null;
  comparison: PublishingPackComparison | null;
};
export interface PlatformPublishingPackDownload {
  /** Set when the submission already references an imported file with this exact SHA-256. */
  boundPluginVersionId?: string;
  url: string;
  sha256: string;
  filename: string;
}

function packs({ projectId, submissionId }: Scope) {
  return directorySubmissionsPath(projectId, submissionId) + "/packs";
}

export abstract class PublishingPackClient extends DirectorySubmissionClient {
  getPublishingPack(
    scope: Scope,
    options?: Options
  ): Promise<PlatformPublishingPackView> {
    return this.request("GET", packs(scope), {}, options);
  }
  generatePublishingPack(
    params: Versioned,
    options?: Options
  ): Promise<PlatformPublishingPackView> {
    return this.request(
      "POST",
      packs(params) + "/generate",
      { body: { expectedRevision: params.expectedRevision } },
      options
    );
  }
  updatePublishingPack(
    params: Versioned & { edits: PlatformPublishingPackEdits },
    options?: Options
  ): Promise<PlatformPublishingPackView> {
    return this.request(
      "PATCH",
      packs(params),
      {
        body: {
          expectedRevision: params.expectedRevision,
          edits: params.edits,
        },
      },
      options
    );
  }
  verifyPublishingPackVideo(
    params: Versioned,
    options?: Options
  ): Promise<PlatformPublishingPackView> {
    return this.request(
      "POST",
      packs(params) + "/verify-video",
      { body: { expectedRevision: params.expectedRevision } },
      options
    );
  }
  savePublishingPackRevision(
    params: Versioned & { idempotencyKey: string },
    options?: Options
  ): Promise<PlatformPublishingPackRevision> {
    return this.request(
      "POST",
      packs(params) + "/revisions",
      {
        body: {
          expectedRevision: params.expectedRevision,
          idempotencyKey: params.idempotencyKey,
        },
      },
      options
    );
  }
  listPublishingPackRevisions(
    scope: Scope & { before?: number; limit?: number },
    options?: Options
  ): Promise<PlatformPublishingPackHistory> {
    return this.request(
      "GET",
      packs(scope) + "/revisions",
      { query: { before: scope.before, limit: scope.limit } },
      options
    );
  }
  comparePublishingPack(
    params: Scope & { from?: number; to?: number },
    options?: Options
  ): Promise<PlatformPublishingPackDiff> {
    return this.request(
      "GET",
      packs(params) + "/compare",
      { query: { from: params.from, to: params.to } },
      options
    );
  }
  downloadPublishingPack(
    params: Scope & {
      number: number;
      kind: "pack" | "plugin";
      checkBinding?: boolean;
    },
    options?: Options
  ): Promise<PlatformPublishingPackDownload> {
    return this.request(
      "GET",
      packs(params) +
        "/revisions/" +
        encodeURIComponent(params.number) +
        "/download",
      {
        query: {
          kind: params.kind,
          ...(params.checkBinding && { checkBinding: "true" }),
        },
      },
      options
    );
  }
}
