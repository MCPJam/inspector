/**
 * Draws the conformance share card as a PNG on the server, for the og:image of
 * a shared run's link: a headless Chromium screenshot of the card's SVG, the
 * same markup the share dialog shows and saves.
 *
 * Where Chromium is not installed (npx and desktop installs, which a crawler
 * cannot reach anyway) there is no card: this returns null and the link
 * unfurls with its title alone (`headless-chromium.ts`).
 *
 * The page runs no JavaScript and every request it makes is aborted: the SVG
 * carries its fonts and wordmark inline, and nothing else may load.
 */

import {
  SHARE_CARD_FONT_FACES,
  SHARE_CARD_HEIGHT,
  SHARE_CARD_WIDTH,
  buildConformanceShareCardSvg,
  type ConformanceShareCardData,
} from "@/shared/conformance-share-card";
import { logger } from "../../utils/logger.js";
import {
  closeHeadlessChromium,
  inlineFontFaceCss,
  withStaticPage,
} from "../headless-chromium.js";

const RENDER_TIMEOUT_MS = 15_000;

/**
 * Chromium now and then cannot copy a picture from the page it drew. It tries
 * a few times without a wait, and Playwright does not try again.
 */
const NO_SCREENSHOT =
  "Protocol error (Page.captureScreenshot): Unable to capture screenshot";

/** One try, in a fresh context. */
async function drawCardPng(
  data: ConformanceShareCardData,
): Promise<Uint8Array | null> {
  return withStaticPage(
    { width: SHARE_CARD_WIDTH, height: SHARE_CARD_HEIGHT },
    async (context) => {
      const svg = buildConformanceShareCardSvg(data, {
        fontFaceCss: await inlineFontFaceCss(SHARE_CARD_FONT_FACES),
      });
      const page = await context.newPage();
      await page.setContent(
        `<!doctype html><body style="margin:0;background:#000">${svg}</body>`,
        { timeout: RENDER_TIMEOUT_MS },
      );
      return page.screenshot({ type: "png", timeout: RENDER_TIMEOUT_MS });
    },
  );
}

/**
 * The card as a 1200 × 630 PNG, or null where there is no Chromium to draw it.
 * Drawn once more when Chromium gives no screenshot; any other error, and a
 * second failure, are thrown.
 */
export async function renderConformanceShareCardPng(
  data: ConformanceShareCardData,
): Promise<Uint8Array | null> {
  try {
    return await drawCardPng(data);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes(NO_SCREENSHOT)) {
      throw error;
    }
    logger.warn("Chromium gave no share card screenshot; drawing it again");
    return drawCardPng(data);
  }
}

/** Closes the browser the cards were drawn in, if any (idle, and tests). */
export const closeShareCardBrowser = closeHeadlessChromium;
