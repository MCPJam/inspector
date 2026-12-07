/**
 * Evidence of a web client turn: pictures of the vendor's own page after the
 * reply, for an eval's goal judge to read. Taken in the turn's open window,
 * before it lets go of its browser, and only when the turn asks for them
 * (eval runs; never the Playground).
 *
 * Capturing never throws. A capture that can't be taken is named in
 * `unavailable`, which makes the judge's verdict inconclusive, and never
 * reaches the turn's own error handling: an evidence failure must not send
 * the prompt again or start recovery, and a Stop during capture keeps the
 * reply the turn already has.
 */
import { logger } from "../../../utils/logger.js";
import type { PageDriver, PageScreenshot } from "../../../utils/harness/real-ui/page-driver.js";
import type { RealUiPageModule } from "../../../utils/harness/real-ui/page-module.js";

export type WebEvidenceCapture = {
  /** What the picture shows, for the step list. */
  label: string;
  /** When it was taken, ms since epoch. */
  at: number;
  screenshot: PageScreenshot;
};

export type WebTurnEvidence = {
  captures: WebEvidenceCapture[];
  /** Why a capture the turn asked for is missing. Empty when none is. */
  unavailable: string[];
};

const COPY = {
  noCamera: "This browser can't capture the vendor's page, so the reply has no picture.",
  stopped: "The run was stopped before the vendor's page was captured.",
  unsafe: "The vendor's page showed a sign-in, a check or a dialog after the reply, so it wasn't captured.",
  failed: "The vendor's page couldn't be captured after the reply.",
} as const;

/** The page as the reply left it, if it may be captured. */
export async function captureReplyEvidence(args: {
  driver: PageDriver;
  module: RealUiPageModule;
  signal?: AbortSignal;
}): Promise<WebTurnEvidence> {
  const { driver, module, signal } = args;
  const missing = (reason: string): WebTurnEvidence => ({ captures: [], unavailable: [reason] });
  if (!driver.screenshot) return missing(COPY.noCamera);
  if (signal?.aborted) return missing(COPY.stopped);
  if (!(await module.captureSafe(driver))) return missing(COPY.unsafe);
  try {
    const screenshot = await driver.screenshot();
    if (signal?.aborted) return missing(COPY.stopped);
    // A dialog or a sign-in redirect can appear between the check and the picture.
    if (!(await module.captureSafe(driver))) return missing(COPY.unsafe);
    return { captures: [{ label: "The vendor's page after the reply", at: Date.now(), screenshot }], unavailable: [] };
  } catch (error) {
    logger.warn("[web-clients] the vendor's page could not be captured", {
      module: module.id,
      message: error instanceof Error ? error.message : String(error),
    });
    return missing(COPY.failed);
  }
}
