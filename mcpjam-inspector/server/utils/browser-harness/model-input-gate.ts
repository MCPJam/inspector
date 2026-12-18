/// <reference lib="dom" />
import type { Page } from "playwright";
import type { BrowserActionSpec } from "../mcp-app-browser-harness";

/**
 * Keeps the model under test's `computer` input inside its App on the run
 * page. Only the persona, a script or an eval agent step acts as the user
 * there. Per-App origins stop App code, not the model's own clicks, which the
 * harness applies to the whole page.
 *
 * A pointer action applies only where the host page's own hit test reaches
 * the active App's frame, so host chrome drawn over the App (a dialog, a menu,
 * display-mode controls) is refused as well as the chrome beside it. Keys and
 * typing apply only while focus is inside the App. A refused action sends no
 * input. While a model action runs, the host bindings that act as the user
 * refuse (`acting`), in case a click reaches host chrome anyway.
 */

/** The note a refused model action's result carries. */
export const OUTSIDE_APP = "outside_app";

const POINTER_ACTIONS = new Set(["left_click", "double_click", "right_click", "mouse_move", "scroll"]);
const KEY_ACTIONS = new Set(["type", "key"]);

/** The part of `host-page.ts`'s page API the checks read. */
type HostPage = typeof globalThis & {
  __mcpjamHarness: { appFrame(widgetId: string): HTMLIFrameElement | null };
};

export class ModelInputGate {
  private running = 0;
  /** Where the last admitted pointer action left the mouse. */
  private pointer: [number, number] | undefined;

  /** True while a model action runs. */
  get acting(): boolean {
    return this.running > 0;
  }

  async during<T>(action: () => Promise<T>): Promise<T> {
    this.running += 1;
    try {
      return await action();
    } finally {
      this.running -= 1;
    }
  }

  /**
   * Scrolls the App's frame into view, then returns the action to apply, with
   * its pointer resolved, or `undefined` when it would reach outside the App.
   * Call it after the App is shown, right before applying the action.
   */
  async admit(page: Page, appId: string, action: BrowserActionSpec): Promise<BrowserActionSpec | undefined> {
    const pointer = POINTER_ACTIONS.has(action.action);
    // A scroll without a coordinate turns the wheel where the model last
    // pointed. A script's step can move the mouse in between, so the action
    // moves it back there first.
    const point = pointer ? action.coordinate ?? (action.action === "scroll" ? this.pointer : undefined) : undefined;
    if (pointer && !point) return undefined;
    const inside = await page.evaluate(({ id, at, keys, click }) => {
      const frame = (globalThis as HostPage).__mcpjamHarness.appFrame(id);
      if (!frame) return false;
      // An inline App scrolls with the conversation; bring it back first.
      frame.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      // Focus inside a frame makes the frame its document's active element.
      if (keys) return document.activeElement === frame;
      if (!at) return true;
      if (document.elementFromPoint(at[0], at[1]) !== frame) return false;
      // Tab past the App's last control takes focus off the page. A click
      // gives it back in a browser, but not in headless Chromium.
      if (click && !document.hasFocus()) window.focus();
      return true;
    }, { id: appId, at: point, keys: KEY_ACTIONS.has(action.action), click: action.action.endsWith("_click") });
    if (!inside) return undefined;
    if (!point) return action;
    this.pointer = point;
    return { ...action, coordinate: point };
  }
}
