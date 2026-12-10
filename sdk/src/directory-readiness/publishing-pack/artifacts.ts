import { xmldomParseXml } from "../../openai-readiness/package/svg-xml-node.js";
import { PluginBundleError } from "../../plugin-bundle/validation.js";
import { sha256HexBytes } from "../../plugin-bundle/hashes.js";
import { sniffImageMimeType } from "../../openai-readiness/package/image-dimensions.js";
import {
  jsonBytes,
  readDocument,
  readPublishingArchive,
  record,
  textBytes,
  writeArchive,
  type PackFiles,
} from "./archive.js";
import { publishingPackGaps } from "./gaps.js";
import { claudePublishingForm } from "./claude-form.js";
import { fillPublishingManifest, unsafePublicFile } from "./manifest.js";
import type { PublishingPackDraft, PublishingPackGap } from "./types.js";

export interface PublishingPackAssets {
  sourcePluginZip?: Uint8Array;
  media?: { id: string; bytes: Uint8Array }[];
  icon?: { path: string; bytes: Uint8Array };
}

const badPackage = (
  id: string,
  observation: string,
  nextAction: string
): PublishingPackGap => ({ id, status: "failed", observation, nextAction });

async function pluginArtifact(
  draft: PublishingPackDraft,
  assets: PublishingPackAssets,
  gaps: PublishingPackGap[]
) {
  let files: PackFiles = new Map();
  let manifestPath = "plugin.json";
  let overlayPath;
  let hasBindings = false;
  if (draft.plugin) {
    if (!assets.sourcePluginZip) {
      gaps.push(
        badPackage(
          "package.source",
          "The original plugin bytes are unavailable.",
          "Restore or reimport the selected package."
        )
      );
      return;
    }
    const original = await readPublishingArchive(assets.sourcePluginZip);
    if (draft.plugin.bundleHash !== original.parsed.bundleHash) {
      gaps.push(
        badPackage(
          "package.source",
          "The source ZIP differs from the selected version.",
          "Provide the original plugin ZIP."
        )
      );
      return;
    }
    files = original.files;
    ({ manifestPath, overlayPath } = original.parsed.interpretation);
    const identity = readDocument(files, manifestPath);
    const target = overlayPath ? readDocument(files, overlayPath) : identity;
    hasBindings =
      files.has(".app.json") ||
      identity.apps != null ||
      target.apps != null ||
      record(record(target.extensions)["com.openai"]).apps != null;
    if (
      hasBindings &&
      !Object.values(draft.plugin.servers).includes(draft.server.url)
    ) {
      gaps.push(
        badPackage(
          "package.bindings",
          "This release references a registered app without its public MCP URL.",
          "Declare its MCP server in the source before generating a public upload."
        )
      );
      return;
    }
  }
  const restricted = unsafePublicFile(files);
  if (restricted) {
    gaps.push(
      badPackage(
        "package.private-content",
        `The source file ${restricted} contains private configuration or lifecycle hooks.`,
        "Prepare public plugin source and regenerate the draft."
      )
    );
    return;
  }
  if (assets.icon) {
    const path = assets.icon.path.replace(/^\.\//, "");
    if (
      draft.listing.iconPath.replace(/^\.\//, "") !== path ||
      !/^assets\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.(png|jpe?g|webp|svg)$/i.test(
        path
      ) ||
      !sniffImageMimeType(assets.icon.bytes, { parseXml: xmldomParseXml })
    ) {
      gaps.push(
        badPackage(
          "package.icon",
          "The selected icon is not a supported image at the declared asset path.",
          "Upload an image and choose its package asset path."
        )
      );
      return;
    }
    files.set(path, { bytes: assets.icon.bytes });
  }
  if (
    !draft.plugin ||
    hasBindings ||
    assets.icon ||
    draft.editedFields.some((key) => key !== "reviewerInstructions")
  ) {
    fillPublishingManifest(files, draft, manifestPath, overlayPath);
  }
  if (
    draft.listing.iconPath &&
    !files.has(draft.listing.iconPath.replace(/^\.\//, ""))
  ) {
    gaps.push(
      badPackage(
        "package.icon",
        "The declared icon is missing from this archive.",
        "Attach the icon or choose an existing package asset."
      )
    );
  }
  const sensitive = unsafePublicFile(files);
  if (sensitive) {
    gaps.push(
      badPackage(
        "package.private-content",
        `The edited file ${sensitive} contains private configuration.`,
        "Remove private data from the listing and cases."
      )
    );
    return;
  }
  const canReuse =
    draft.plugin &&
    !hasBindings &&
    !assets.icon &&
    !draft.editedFields.some((k) => k !== "reviewerInstructions");
  const bytes =
    canReuse && assets.sourcePluginZip
      ? assets.sourcePluginZip
      : await writeArchive(files);
  // Validate the same archive returned to the caller, including its real central directory.
  const { gaps: archiveGaps } = await readPublishingArchive(bytes);
  gaps.push(...archiveGaps);
  return bytes;
}

export async function buildPublishingArtifacts(
  draft: PublishingPackDraft,
  assets: PublishingPackAssets = {}
): Promise<{
  draft: PublishingPackDraft;
  packZip: Uint8Array;
  pluginZip?: Uint8Array;
  gaps: PublishingPackGap[];
}> {
  if (assets.icon) {
    draft = {
      ...draft,
      icon: {
        path: assets.icon.path.replace(/^\.\//, ""),
        digest: await sha256HexBytes(assets.icon.bytes),
      },
    };
  }
  // Archive checks stored with a previous draft describe different bytes.
  // Recompute them from the artifact that will be returned to this caller.
  const gaps = publishingPackGaps(draft).filter(
    (gap) => !/^(?:archive|package)\./.test(gap.id)
  );
  const files: PackFiles = new Map();
  let pluginZip: Uint8Array | undefined;
  if (draft.directory === "openai") {
    try {
      pluginZip = await pluginArtifact(draft, assets, gaps);
    } catch (error) {
      const reason =
        error instanceof PluginBundleError ? ` (${error.code})` : "";
      gaps.push(
        badPackage(
          "package.validation",
          `The exact plugin archive could not be validated${reason}.`,
          "Check the source ZIP and the edited manifest, then regenerate."
        )
      );
    }
    if (pluginZip) files.set("plugin.zip", { bytes: pluginZip });
  }
  const approved = draft.evidence.media.filter((a) => a.approved);
  const media: { id: string; file: string }[] = [];
  for (const item of approved) {
    const content = assets.media?.find((a) => a.id === item.id)?.bytes;
    const extension = item.filename.split(".").at(-1)?.toLowerCase() ?? "";
    const supported =
      item.kind === "screenshot"
        ? /^(?:png|jpe?g|webp)$/
        : /^(?:mp4|webm|mov)$/;
    if (!content?.length || !supported.test(extension)) {
      gaps.push(
        badPackage(
          `media.${item.id}`,
          "An approved media file could not be included.",
          "Restore the recording or screenshot and export again."
        )
      );
      continue;
    }
    const path = `media/${item.kind}-${media.length + 1}.${extension}`;
    files.set(path, { bytes: content });
    media.push({ id: item.id, file: path });
  }
  const reviewed = draft.cases.map((c) => {
    const result = draft.evidence.caseResults?.find((r) => r.caseId === c.id);
    return { ...c, result: result ?? { status: "draft" } };
  });
  files.set("reviewer-cases.json", { bytes: jsonBytes(reviewed) });
  files.set("reviewer-instructions.md", {
    bytes: textBytes(
      [
        `# ${draft.listing.displayName} reviewer instructions`,
        "",
        draft.listing.reviewerInstructions,
        "",
        `MCP endpoint: ${draft.server.url}`,
        `Authentication: ${draft.server.authentication}`,
        "",
        "Use the credentials provided separately in the directory's secure reviewer form.",
        "",
        ...reviewed.map(
          (c) =>
            `- ${c.prompt}\n  Expected: ${c.expected || "Publisher input needed"}\n  Result: ${c.result.status}`
        ),
      ].join("\n")
    ),
  });
  if (draft.directory === "claude") {
    files.set("claude-connector.json", {
      bytes: jsonBytes({
        connection: {
          url: draft.server.url,
          authentication: draft.server.authentication,
        },
        tools: draft.server.tools.map(({ name, description, annotations }) => ({
          name,
          description,
          annotations: {
            title: annotations?.title,
            readOnlyHint: annotations?.readOnlyHint,
            destructiveHint: annotations?.destructiveHint,
            openWorldHint: annotations?.openWorldHint,
            idempotentHint: annotations?.idempotentHint,
          },
        })),
        listing: draft.listing,
        submissionForm: claudePublishingForm(draft),
        reviewerCases: reviewed,
        media,
      }),
    });
  }
  const reportGaps = [...new Map(gaps.map((gap) => [gap.id, gap])).values()];
  files.set("publishing-report.json", {
    bytes: jsonBytes({
      directory: draft.directory,
      status: reportGaps.length ? "draft" : "ready",
      listing: draft.listing,
      source: {
        endpoint: draft.server.url,
        catalogRevision: draft.server.revision,
        packageVersion: draft.listing.version || undefined,
      },
      ...(draft.evidence.reviewer?.evidenceSource === "emulator-case" && {
        evidenceSource: "MCPJam emulator",
      }),
      reviewer: draft.evidence.reviewer,
      checks: draft.evidence.checks.filter(
        (check) => !/^(?:archive|package)\./.test(check.id)
      ),
      video: draft.evidence.video,
      media,
      gaps: reportGaps,
    }),
  });
  return {
    draft,
    packZip: await writeArchive(files),
    ...(pluginZip && { pluginZip }),
    gaps: reportGaps,
  };
}
