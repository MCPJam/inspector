/**
 * Waits for the newest MCP App on the vendor's page to draw. claude.ai shows
 * the tool's card with the reply and loads the App into it after, so a
 * picture or a step right after the reply can find the card still empty.
 * Shared by the reply's capture (`evidence/capture.ts`) and the eval's steps
 * on the App (`vendor-page-steps.ts`).
 */
import { parseA11yTree } from "../../utils/harness/real-ui/a11y-tree.js";
import { logger } from "../../utils/logger.js";
import { PageDriverError, type PageDriver } from "../../utils/harness/real-ui/page-driver.js";
import type { RealUiPageModule, VendorApp } from "../../utils/harness/real-ui/page-module.js";

/** How long to wait for an App to draw. */
export const APP_WAIT_MS = 20_000;

export type AppsOnPage = {
  /** The Apps the vendor drew, oldest first, as last read: with `appsBefore`, only the ones after those. */
  apps: VendorApp[];
  /** Whether the newest one has drawn content. */
  drawn: boolean;
};

/**
 * The page's Apps once the newest has drawn, or as they are when `timeoutMs`
 * runs out. Undefined where this browser or module can't find Apps. With
 * `onlyIfShown`, a page with no App card ends the wait at once. In a chat
 * that went on from earlier turns, `appsBefore` is how many Apps those drew:
 * only later ones are this turn's. A stop (`signal`) throws, like every other
 * wait on the page.
 */
export async function waitForNewestApp(
  driver: PageDriver,
  module: Pick<RealUiPageModule, "appFrames">,
  options: { timeoutMs?: number; signal?: AbortSignal; onlyIfShown?: boolean; appsBefore?: number } = {},
): Promise<AppsOnPage | undefined> {
  if (!driver.accessibilityTree || !module.appFrames) return undefined;
  const readTree = driver.accessibilityTree.bind(driver);
  const appFrames = module.appFrames.bind(module);
  const seen: AppsOnPage = { apps: [], drawn: false };
  const settled = async () => {
    seen.apps = appFrames(parseA11yTree(await readTree())).slice(options.appsBefore ?? 0);
    seen.drawn = (seen.apps[seen.apps.length - 1]?.root.children.length ?? 0) > 0;
    return seen.drawn || (options.onlyIfShown === true && seen.apps.length === 0);
  };
  try {
    await driver.waitFor(settled, {
      timeoutMs: options.timeoutMs ?? APP_WAIT_MS,
      ...(options.signal ? { signal: options.signal } : {}),
      what: "the vendor's App to draw",
    });
  } catch (error) {
    // Not drawn in time: the caller goes on with what the page shows.
    if (!(error instanceof PageDriverError && error.code === "timeout")) throw error;
  }
  return seen;
}

/**
 * How many Apps the page shows now, before a turn's send, or undefined where
 * they can't be counted. Never throws: the turn then waits for the newest.
 */
export async function appsShown(
  driver: PageDriver,
  module: Pick<RealUiPageModule, "appFrames">,
): Promise<number | undefined> {
  if (!driver.accessibilityTree || !module.appFrames) return undefined;
  try {
    return module.appFrames(parseA11yTree(await driver.accessibilityTree())).length;
  } catch (error) {
    logger.debug("[web-clients] the page's Apps couldn't be counted before the send", {
      message: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}
