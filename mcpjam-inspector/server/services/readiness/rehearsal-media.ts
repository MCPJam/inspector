import { z } from "zod";
import { getInternalBackendConfig } from "../internal-backend.js";
import type { ReadinessLease } from "./backend-client.js";
import type { RehearsalMedia } from "./emulator-rehearsal.js";

const mediaSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  mime: z.enum(["image/jpeg", "image/png", "video/webm"]),
  kind: z.enum(["screenshot", "recording"]),
  runId: z.string(),
  caseId: z.string(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type ReviewerMediaReference = z.infer<typeof mediaSchema>;
export interface SavedRehearsalMedia {
  media: ReviewerMediaReference[];
  mediaGap?: string;
}

export async function saveRehearsalMedia(
  lease: ReadinessLease,
  caseId: string,
  files: RehearsalMedia,
  signal: AbortSignal,
): Promise<SavedRehearsalMedia> {
  const { convexUrl, serviceToken } = getInternalBackendConfig();
  const media: ReviewerMediaReference[] = [];
  const gaps: string[] = [];
  for (const kind of ["screenshot", "recording"] as const) {
    const bytes = files[kind];
    if (!bytes?.byteLength) {
      gaps.push("No " + kind + " was captured.");
      continue;
    }
    if (
      bytes.byteLength > (kind === "recording" ? 16 * 1024 * 1024 : 256 * 1024)
    ) {
      gaps.push("The " + kind + " exceeded the capture size limit.");
      continue;
    }
    const mime =
      kind === "recording"
        ? "video/webm"
        : bytes[0] === 0xff && bytes[1] === 0xd8
          ? "image/jpeg"
          : "image/png";
    try {
      const response = await fetch(
        convexUrl + "/internal/v1/claude-readiness/runs/rehearsal-media",
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
          headers: {
            "x-inspector-service-token": serviceToken,
            "content-type": mime,
            "x-mcpjam-readiness-run-id": lease.runId,
            "x-mcpjam-readiness-job-id": lease.jobId,
            "x-mcpjam-readiness-case-id": encodeURIComponent(caseId),
          },
          body: Uint8Array.from(bytes),
        },
      );
      if (!response.ok) throw new Error("The capture could not be stored.");
      const saved = z
        .object({ ok: z.literal(true), media: mediaSchema })
        .parse(await response.json()).media;
      if (
        saved.runId !== lease.runId ||
        saved.caseId !== caseId ||
        saved.kind !== kind ||
        saved.mime !== mime
      )
        throw new Error("The capture receipt did not match the run.");
      media.push(saved);
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof Error)) throw error;
      gaps.push(
        "The " +
          kind +
          " could not be saved for this run. Rerun the reviewer case.",
      );
    }
  }
  return { media, ...(gaps.length && { mediaGap: gaps.join(" ") }) };
}
