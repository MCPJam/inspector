import { downloadBlob } from "@/lib/download-text-file";
import type { readinessPlatformClient } from "./directory-readiness-api";

type PackDownload = Awaited<
  ReturnType<
    ReturnType<typeof readinessPlatformClient>["downloadPublishingPack"]
  >
>;

export async function readPublishingPackFile(
  file: PackDownload,
): Promise<Blob> {
  const response = await fetch(file.url, { credentials: "omit" });
  if (!response.ok)
    throw new Error(
      "The file could not be retrieved. Download it again to get a new link.",
    );
  const bytes = await response.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  if (hash !== file.sha256)
    throw new Error(
      "The downloaded ZIP did not match its saved revision. Download it again.",
    );
  return new Blob([bytes], { type: "application/zip" });
}

export async function downloadPublishingPackFile(
  file: PackDownload,
): Promise<void> {
  downloadBlob(file.filename, await readPublishingPackFile(file));
}
