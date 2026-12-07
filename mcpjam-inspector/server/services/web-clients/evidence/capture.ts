/**
 * Evidence of a web client turn: pictures of the vendor's own page after the
 * reply, for an eval's goal judge to read. Taken in the turn's open window,
 * before it lets go of its browser, and only when the turn asks for them
 * (eval runs; never the Playground).
 *
 * A page with an MCP App card is captured once the newest App has drawn
 * (`vendor-app-wait.ts`), so the judge never reads a card still loading as a
 * blank App; one that hasn't drawn in time is captured as it is, and its
 * label says so. claude.ai can show the reply before it puts the App's frame
 * in the card, so when the turn called a tool that declares an App
 * (`expectApp`), the capture waits for the App to appear as well.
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
import { waitForNewestApp } from "../vendor-app-wait.js";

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
  unsafe:
    "The vendor's page showed a sign-in, a check or a dialog after the reply, or the account's own chats couldn't be hidden, so it wasn't captured.",
  failed: "The vendor's page couldn't be captured after the reply.",
} as const;

/** How long an App that has drawn gets to finish animating in before the picture. */
const APP_SETTLE_MS = 2_000;

const LABEL = {
  page: "The vendor's page after the reply",
  appNotDrawn: "The vendor's page after the reply (its App hadn't drawn yet)",
} as const;

/** The page as the reply left it, if it may be captured. */
export async function captureReplyEvidence(args: {
  driver: PageDriver;
  module: RealUiPageModule;
  signal?: AbortSignal;
  /** How long to wait for an App on the page to draw. */
  appWaitMs?: number;
  /** True when the turn called a tool that declares an MCP App, so one is coming even if no frame is on the page yet. */
  expectApp?: () => boolean;
  /** How long a drawn App gets to finish animating in. */
  appSettleMs?: number;
  /** In a chat that went on from earlier turns, the Apps those drew: only later ones are this turn's. */
  appsBefore?: number;
}): Promise<WebTurnEvidence> {
  const { driver, module, signal } = args;
  const missing = (reason: string): WebTurnEvidence => ({ captures: [], unavailable: [reason] });
  if (!driver.screenshot) return missing(COPY.noCamera);
  if (signal?.aborted) return missing(COPY.stopped);
  try {
    const label = await appReadyLabel(args);
    if (signal?.aborted) return missing(COPY.stopped);
    if (!(await module.captureSafe(driver))) return missing(COPY.unsafe);
    const screenshot = await driver.screenshot();
    if (signal?.aborted) return missing(COPY.stopped);
    // A dialog or a sign-in redirect can appear between the check and the picture.
    if (!(await module.captureSafe(driver))) return missing(COPY.unsafe);
    return { captures: [{ label, at: Date.now(), screenshot }], unavailable: [] };
  } catch (error) {
    if (signal?.aborted) return missing(COPY.stopped);
    logger.warn("[web-clients] the vendor's page could not be captured", {
      module: module.id,
      message: error instanceof Error ? error.message : String(error),
    });
    return missing(COPY.failed);
  }
}

/**
 * Waits for the page's newest App to draw, where the module finds Apps and
 * one is on the page, or is coming because the turn called an App's tool. A
 * wait that fails is logged and the page is captured as it is.
 */
async function appReadyLabel(args: {
  driver: PageDriver;
  module: RealUiPageModule;
  signal?: AbortSignal;
  appWaitMs?: number;
  expectApp?: () => boolean;
  appSettleMs?: number;
  appsBefore?: number;
}): Promise<string> {
  try {
    const expected = args.expectApp?.() === true;
    const shown = await waitForNewestApp(args.driver, args.module, {
      onlyIfShown: !expected,
      ...(args.appWaitMs !== undefined ? { timeoutMs: args.appWaitMs } : {}),
      ...(args.signal ? { signal: args.signal } : {}),
      ...(args.appsBefore !== undefined ? { appsBefore: args.appsBefore } : {}),
    });
    // An App draws its content in over a moment (Excalidraw fades its shapes in).
    if (shown?.drawn) await settle(args.appSettleMs ?? APP_SETTLE_MS, args.signal);
    if (!shown || shown.drawn || (shown.apps.length === 0 && !expected)) return LABEL.page;
    logger.warn("[web-clients] the vendor's App hadn't drawn when the reply was captured", { module: args.module.id });
    return LABEL.appNotDrawn;
  } catch (error) {
    // A stop is the caller's to report; anything else leaves the page as it is.
    if (args.signal?.aborted) throw error;
    logger.debug("[web-clients] the vendor's App couldn't be read before the capture", {
      module: args.module.id,
      message: error instanceof Error ? error.message : String(error),
    });
    return LABEL.page;
  }
}

/** Waits `ms`, or rejects as soon as the run is stopped. */
function settle(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const done = () => {
      signal?.removeEventListener("abort", stop);
      resolve();
    };
    const timer = setTimeout(done, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", stop, { once: true });
  });
}
