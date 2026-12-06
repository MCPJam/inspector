import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Context } from "hono";
import JSZip from "jszip";
import {
  buildPublishingArtifacts,
  editPublishingDraft,
  type PublishingPackDraft,
} from "@mcpjam/sdk";
import type { PlatformDirectorySubmission } from "@mcpjam/sdk/platform";
import {
  writeArchive,
  textBytes,
} from "../../../../../sdk/src/directory-readiness/publishing-pack/archive.js";
import { samplePackageFiles } from "../../../../../sdk/tests/plugin-bundle/chatgpt-package-fixtures.js";
import { discoverPublishingDraft } from "../publishing-pack-source.js";
import type { PublishingPackStore } from "../publishing-pack-store.js";

const { sourceZip } = vi.hoisted(() => ({
  sourceZip: { bytes: new Uint8Array() },
}));
vi.mock("../publishing-connection.js", () => ({
  resolvePublishingConnection: async () => ({
    attempts: [],
    config: { name: "Sample Notes" },
    url: new URL("https://mcp.example.com/mcp"),
    endpoint: "https://mcp.example.com/mcp",
    authMode: "oauth",
    selected: true,
    connectionFingerprint: "account-1",
  }),
  listPublishingTools: async () => [],
  publishingCatalogHash: () => "17",
}));
vi.mock("../publishing-pack-evidence.js", () => ({
  packEvidence: async () => ({
    evidence: { checks: [], media: [] },
    update: false,
  }),
}));
vi.mock("../publishing-pack-store.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../publishing-pack-store.js")>()),
  artifactBytes: async () => sourceZip.bytes,
}));

const c = {
  req: { raw: { signal: new AbortController().signal } },
} as unknown as Context;
const store = {
  convex: { query: async () => ({ url: "https://storage.example.com/zip" }) },
} as unknown as PublishingPackStore;
// Imported from an earlier graded package whose name differs from the one
// selected for this pack.
const submission = {
  directory: "openai",
  pluginVersionId: "version-1",
  answers: [
    { key: "listing.displayName", value: "Older name", origin: "imported" },
    {
      key: "reviewer.signInSteps",
      value: "Use the review account.",
      origin: "set",
    },
  ],
} as unknown as PlatformDirectorySubmission;

async function exported(draft: PublishingPackDraft) {
  const { pluginZip, packZip } = await buildPublishingArtifacts(draft, {
    sourcePluginZip: sourceZip.bytes,
  });
  const plugin = await JSZip.loadAsync(pluginZip!);
  const manifest = JSON.parse(
    await plugin.file("plugin.json")!.async("string"),
  );
  const pack = await JSZip.loadAsync(packZip);
  const report = JSON.parse(
    await pack.file("publishing-report.json")!.async("string"),
  );
  return {
    pluginName: manifest.extensions["com.openai"].interface.displayName,
    reportName: report.listing.displayName,
    reviewerInstructions: report.listing.reviewerInstructions,
  };
}

describe("discoverPublishingDraft with an imported OpenAI plugin", () => {
  beforeAll(async () => {
    sourceZip.bytes = await writeArchive(
      new Map(
        Object.entries(samplePackageFiles()).map(([path, text]) => [
          path,
          { bytes: textBytes(text) },
        ]),
      ),
    );
  });

  it.each([
    ["without other edits", (draft: PublishingPackDraft) => draft],
    [
      "after an unrelated edit",
      (draft: PublishingPackDraft) =>
        editPublishingDraft(draft, {
          listing: { description: "An edited description." },
        }),
    ],
  ])("reports the listing that plugin.zip carries, %s", async (_case, edit) => {
    const draft = await discoverPublishingDraft(c, store, submission, null);
    expect(await exported(edit(draft))).toEqual({
      pluginName: "Sample Notes",
      reportName: "Sample Notes",
      reviewerInstructions: "Use the review account.",
    });
  });
});
