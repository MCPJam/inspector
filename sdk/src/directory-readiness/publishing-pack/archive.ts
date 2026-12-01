import JSZip from "jszip";
import { parsePluginBundle } from "../../plugin-bundle/parse.js";
import { DEFAULT_PLUGIN_BUNDLE_LIMITS } from "../../plugin-bundle/types.js";
import {
  createZipPluginFileSource,
  collectZipArchiveObservations,
} from "../../plugin-bundle/node-file-sources.js";
import { sha256HexBytes } from "../../plugin-bundle/hashes.js";
import { readOpenAIPluginPackage } from "../../openai-readiness/package/reader.js";
import { xmldomParseXml } from "../../openai-readiness/package/svg-xml-node.js";
import { OPENAI_ARCHIVE_LIMITS } from "../../openai-readiness/profile.js";
import type { PublishingPackGap } from "./types.js";

export type PackFiles = Map<string, { bytes: Uint8Array; mode?: number }>;
const encoder = new TextEncoder();
export const jsonBytes = (value: unknown) =>
  encoder.encode(JSON.stringify(value, null, 2) + "\n");
export const textBytes = (value: string) => encoder.encode(value);

export function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

export function readDocument(
  files: PackFiles,
  path: string
): Record<string, unknown> {
  const file = files.get(path);
  if (!file) return {};
  return record(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(file.bytes))
  );
}

export async function writeArchive(files: PackFiles): Promise<Uint8Array> {
  const archive = new JSZip();
  const date = new Date(Date.UTC(2000, 0, 1));
  for (const path of [...files.keys()].sort()) {
    const file = files.get(path)!;
    archive.file(path, file.bytes, {
      date,
      createFolders: false,
      unixPermissions: file.mode ?? 0o100644,
    });
  }
  return archive.generateAsync({
    type: "uint8array",
    platform: "UNIX",
    compression: "DEFLATE",
  });
}

export async function readPublishingArchive(bytes: Uint8Array) {
  if (bytes.length > OPENAI_ARCHIVE_LIMITS.maxCompressedBytes)
    throw new Error("Plugin ZIP exceeds the directory size limit.");
  const archive = await collectZipArchiveObservations(bytes);
  if (!archive.rawEntryNames || archive.encryptedEntryPaths?.length)
    throw new Error("Choose a complete, unencrypted plugin ZIP.");
  const source = await createZipPluginFileSource(bytes);
  const parsed = await parsePluginBundle(source, {
    profile: "openai-compatible",
  });
  const graded = await readOpenAIPluginPackage(source, {
    archive,
    parseXml: xmldomParseXml,
  });
  const files: PackFiles = new Map();
  const hashes: Record<string, string> = Object.create(null);
  const prefix = parsed.interpretation.rootDirectory
    ? parsed.interpretation.rootDirectory + "/"
    : "";
  for (const entry of await source.list()) {
    if (entry.kind === "directory") continue;
    if (!entry.path.startsWith(prefix))
      throw new Error("The archive contains files outside its plugin folder.");
    const contents = await source.readBytes(
      entry.path,
      DEFAULT_PLUGIN_BUNDLE_LIMITS.maxFileBytes
    );
    const path = entry.path.slice(prefix.length);
    files.set(path, { bytes: contents, mode: entry.mode });
    hashes[path] = await sha256HexBytes(contents);
  }
  const gaps: PublishingPackGap[] = graded.issues
    .filter((issue) => issue.severity === "blocking")
    .map((issue) => ({
      id: `archive.${issue.id}`,
      status: "failed",
      observation: issue.message,
      nextAction: `Correct ${issue.subject || "the plugin source"} and regenerate the package.`,
    }));
  return { files, hashes, parsed, gaps };
}
