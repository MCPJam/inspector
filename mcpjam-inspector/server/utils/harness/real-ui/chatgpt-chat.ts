/**
 * Counting a chatgpt.com chat's messages on the page, so a chat continued
 * across turns keeps its earlier turns' prompts and replies out of this one.
 *
 * chatgpt.com marks a message with either of two attributes, and a page can
 * carry both on one message, the bubble inside the message. Each markup is
 * counted on its own and the larger count stands, so a message is never
 * counted twice.
 */
import { shownCount } from "./claude-web-chat.js";
import type { PageDriver } from "./page-driver.js";

/** The selectors in a `, ` list, each one markup for the same message. */
const markups = (selector: string) => selector.split(",").map((part) => part.trim());

/** How many messages `selector` (one or more markups) finds on the page now. */
export async function shownMessages(driver: PageDriver, selector: string): Promise<number> {
  let most = 0;
  for (const markup of markups(selector)) most = Math.max(most, await shownCount(driver, markup));
  return most;
}

/**
 * The text of the message at `index`, under whichever markup has one there,
 * or undefined while the page shows no message past the first `index`.
 */
export async function messageAt(
  driver: PageDriver,
  selector: string,
  index: number,
): Promise<string | undefined> {
  for (const markup of markups(selector)) {
    const shown = await driver.readText(`${markup} >> nth=${index}`);
    if (shown !== undefined) return shown;
  }
  return undefined;
}
