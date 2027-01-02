/// <reference lib="dom" />
/**
 * Keeps the signed-in account's own chrome (its chat list, its name and
 * avatar) out of a turn's evidence. Hidden, not cropped: a stylesheet the
 * turn adds to the vendor's page makes the module's account elements
 * invisible for the rest of that page's life, so every picture and video
 * frame taken after it shows the chat without them.
 *
 * Only CSS is added. Nothing on the page is clicked, so no collapse toggle
 * or other preference of the account changes, and a stylesheet never
 * reaches into a frame, so an App's frames are untouched.
 *
 * Fails closed: the chrome counts as hidden only when the module's sidebar
 * is on the page and every element it names has no opacity, which hides
 * its whole subtree. A site that renamed its sidebar, or a rule that shows
 * it again, stops the capture rather than letting the account's chats
 * through.
 */
import type { EvaluateArg, PageDriver } from "./page-driver.js";

declare global {
  interface Document {
    /** The stylesheet this module adopted on the page, and when it took effect. */
    mcpjamAccountChrome?: { sheet: CSSStyleSheet; since: number };
  }
}

/**
 * How long after the stylesheet took effect a video frame must be, so a
 * frame the compositor drew from the page before it can't pass.
 */
export const ACCOUNT_CHROME_SETTLE_MS = 150;

export type AccountChromeCheck =
  { hidden: true; since: number } | { hidden: false; why: string };

/**
 * Hides `selectors` on the page if they aren't already, and says whether
 * they are now. `selectors[0]` is the sidebar, which must be on the page.
 */
export async function hideAccountChrome(
  driver: PageDriver,
  selectors: readonly string[],
): Promise<AccountChromeCheck> {
  if (selectors.length === 0) return { hidden: true, since: 0 };
  if (!driver.canEvaluate) {
    return {
      hidden: false,
      why: "This browser can't add a stylesheet to the page.",
    };
  }
  return driver.evaluate(hideInPage, {
    sidebar: selectors[0]!,
    all: selectors.join(", "),
  });
}

/**
 * Runs in the vendor's page, so it uses nothing from this module. The
 * stylesheet is adopted rather than put in `<head>`, where the site's own
 * framework may replace tags, and is added once per document.
 */
async function hideInPage(arg: EvaluateArg): Promise<AccountChromeCheck> {
  const sidebar = String(arg.sidebar);
  const all = String(arg.all);
  let state = document.mcpjamAccountChrome;
  if (!state || !document.adoptedStyleSheets.includes(state.sheet)) {
    const sheet = new CSSStyleSheet();
    // Opacity hides a whole subtree, which no rule on a child can undo.
    sheet.replaceSync(
      `:is(${all}) { opacity: 0 !important; visibility: hidden !important; transition: none !important; animation: none !important; }`,
    );
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    // Two animation frames mean the page has drawn with the sheet. A page
    // in the background draws nothing, so it waits only so long for them.
    await Promise.race([
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
      new Promise<void>((resolve) => setTimeout(resolve, 300)),
    ]);
    state = { sheet, since: Date.now() };
    document.mcpjamAccountChrome = state;
  }
  if (!document.querySelector(sidebar))
    return { hidden: false, why: "The account's sidebar isn't on the page." };
  for (const element of Array.from(document.querySelectorAll(all))) {
    const style = getComputedStyle(element);
    if (style.opacity !== "0") {
      return {
        hidden: false,
        why: "An account element still shows on the page.",
      };
    }
  }
  return { hidden: true, since: state.since };
}
