import { createHash, createHmac } from "node:crypto";
import { makeFunctionReference } from "convex/server";
import type { ConvexHttpClient } from "convex/browser";
import type { PublishingPackDraft } from "@mcpjam/sdk";
import type {
  PlatformPublishingPackRevision,
  PlatformPublishingPackHistory,
  PublishingPackBaseline,
  PlatformPublishingPackDownload,
} from "@mcpjam/sdk/platform";
import { getInspectorServiceToken } from "../../utils/computers/runtime-config.js";
import { ErrorCode, WebRouteError } from "../web/errors.js";
import { translateConvexWriteError } from "./convex-errors.js";

export type PackScope = { projectId: string; submissionId: string };
type StoredDraft = {
  revision: number;
  draft: PublishingPackDraft;
  updatedAt: number;
};
type Receipt = { grantId: string; sha256: string };
export const packConflict = (message: string) =>
  new WebRouteError(409, ErrorCode.CONFLICT, message);
export const packInvalid = (message: string) =>
  new WebRouteError(400, ErrorCode.VALIDATION_ERROR, message);

export function publishingProof(
  operation: string,
  args: object,
  token: string,
  issuedAt = Date.now(),
) {
  const json = JSON.stringify(args, (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : value,
  );
  return {
    issuedAt,
    mac: createHmac("sha256", token)
      .update(
        ["mcpjam:publishing-pack:v1", operation, String(issuedAt), json].join(
          "\n",
        ),
      )
      .digest("hex"),
  };
}
export const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

export async function artifactBytes(
  url: string,
  limit: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  // Only pass a URL issued by an authorized backend artifact query.
  const res = await fetch(url, {
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(60000)])
      : AbortSignal.timeout(60000),
  });
  if (!res.ok || !res.body)
    throw packConflict(
      "The saved file is unavailable. Refresh the draft or restore its source and retry.",
    );
  if (Number(res.headers.get("content-length")) > limit) {
    await res.body.cancel();
    throw packInvalid("The file exceeds the publishing pack size limit.");
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw packInvalid("The file exceeds the publishing pack size limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

export class PublishingPackStore {
  constructor(
    readonly convex: ConvexHttpClient,
    readonly scope: PackScope,
  ) {}
  private async read<T>(name: string, extra: object = {}): Promise<T> {
    try {
      return await this.convex.query(
        makeFunctionReference<"query">("directoryPublishingPacks:" + name),
        { ...this.scope, ...extra },
      );
    } catch (e) {
      throw translateConvexWriteError(e, { resource: "Publishing pack" });
    }
  }
  private async write<T>(name: string, extra: object): Promise<T> {
    const token = getInspectorServiceToken();
    if (!token)
      throw new WebRouteError(
        503,
        ErrorCode.INTERNAL_ERROR,
        "Publishing pack storage is unavailable.",
      );
    const args = { ...this.scope, ...extra };
    const storage = name === "sealUpload" || name === "beginUpload";
    const path =
      (storage
        ? "directoryPublishingPackStorage:"
        : "directoryPublishingPacks:") + name;
    const signed = {
      ...args,
      serviceProof: publishingProof(name, args, token),
    };
    try {
      return name === "sealUpload"
        ? await this.convex.action(
            makeFunctionReference<"action">(path),
            signed,
          )
        : await this.convex.mutation(
            makeFunctionReference<"mutation">(path),
            signed,
          );
    } catch (e) {
      throw translateConvexWriteError(e, { resource: "Publishing pack" });
    }
  }
  draft() {
    return this.read<StoredDraft | null>("getDraft");
  }
  async current(expected?: number) {
    const state = await this.draft();
    if (expected !== undefined && (state?.revision ?? 0) !== expected)
      throw packConflict(
        "The draft changed. Reload it before applying this edit.",
      );
    if (!state) throw packConflict("Generate a publishing pack first.");
    return state;
  }
  put(
    expectedRevision: number,
    draft: PublishingPackDraft,
    iconGrantId?: string,
  ) {
    return this.write<StoredDraft>("putDraft", {
      expectedRevision,
      draft,
      ...(iconGrantId && { iconGrantId }),
    });
  }
  history(before?: number, limit?: number) {
    return this.read<PlatformPublishingPackHistory>("listRevisions", {
      ...(before && { before }),
      ...(limit && { limit }),
    });
  }
  get(number: number) {
    return this.read<
      PlatformPublishingPackRevision & {
        draft: PublishingPackDraft;
        baseline?: PublishingPackBaseline;
      }
    >("getRevision", { number });
  }
  find(idempotencyKey: string, expectedRevision: number) {
    return this.read<PlatformPublishingPackRevision | null>(
      "findRevisionByKey",
      { idempotencyKey, expectedRevision },
    );
  }
  icon() {
    return this.read<{ url: string; sha256: string } | null>("draftIcon");
  }
  download(number: number, kind: "pack" | "plugin") {
    return this.read<PlatformPublishingPackDownload>("download", {
      number,
      kind,
    });
  }
  save(
    expectedRevision: number,
    idempotencyKey: string,
    pack: Receipt,
    plugin?: Receipt,
  ) {
    return this.write<PlatformPublishingPackRevision>("saveRevision", {
      expectedRevision,
      idempotencyKey,
      pack,
      ...(plugin && { plugin }),
    });
  }
  async stage(
    kind: "pack" | "plugin" | "icon",
    bytes: Uint8Array,
    signal?: AbortSignal,
  ): Promise<Receipt> {
    const { uploadUrl, grantId, prefix } = await this.write<{
      uploadUrl: string;
      grantId: string;
      prefix: string;
    }>("beginUpload", { kind });
    const mime = kind === "icon" ? "image/png" : "application/zip";
    const body = new Blob([prefix, Uint8Array.from(bytes)], { type: mime });
    const res = await fetch(uploadUrl, {
      method: "POST",
      headers: { "content-type": mime },
      body,
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(120000)])
        : AbortSignal.timeout(120000),
    });
    if (!res.ok)
      throw packConflict(
        "The publishing pack upload did not finish. Retry saving the revision.",
      );
    const { storageId } = await res.json();
    if (typeof storageId !== "string")
      throw packConflict(
        "Storage returned no artifact. Retry saving the revision.",
      );
    const sealed = await this.write<Receipt>("sealUpload", {
      grantId,
      storageId,
    });
    if (sealed.sha256 !== sha256(bytes))
      throw packConflict(
        "The stored bytes failed checksum verification. Retry saving the revision.",
      );
    return { grantId, sha256: sealed.sha256 };
  }
}
