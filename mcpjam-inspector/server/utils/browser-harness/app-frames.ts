import type { FrameLocator, Locator, Page } from "playwright";
import type { ElementLocator } from "@/shared/scripted-steps";

/**
 * Finds each App on the run page by the tool call that rendered it, never as
 * "the visible App": the real MCP Apps renderer shows several Apps at once,
 * inline in the conversation and in the side panel, each two frames deep.
 *
 * An App has two places on the page:
 * - Its mount: the frame element in the host document whose box is the App,
 *   marked `data-mcpjam-app="<tool call id>"`. A point over the App hits the
 *   mount, and focus inside the App makes it the host's active element, so
 *   the model input gate checks the mount.
 * - Its document: the frame the App's own code runs in, where scripted steps
 *   and ARIA reads act. It is the mount's own frame, unless the mount is a
 *   sandbox proxy, marked `data-mcpjam-app-proxy` as well; then it is the
 *   proxy's one child frame. The proxy writes the App into a fresh unmarked
 *   frame on every mount, so that frame is found through the frame tree each
 *   time and never kept.
 */
export const APP_MOUNT_ATTRIBUTE = "data-mcpjam-app";
export const APP_PROXY_ATTRIBUTE = "data-mcpjam-app-proxy";

/** Host chrome a `scope: "host"` step may target: the App panel's own controls. */
const HOST_CHROME = "#mcpjam-widget-root [data-app-host-chrome]";

/** `value` as a quoted CSS string; a tool call id comes from the model's provider. */
function cssString(value: string): string {
  const escaped = value
    .replace(/["\\]/g, "\\$&")
    .replace(/[\n\r\f]/g, (char) => `\\${char.charCodeAt(0).toString(16)} `);
  return `"${escaped}"`;
}

/** The App's mount in the host document. It matches nothing once the App is gone. */
export function appMount(page: Page, toolCallId: string): Locator {
  return page.locator(`iframe[${APP_MOUNT_ATTRIBUTE}=${cssString(toolCallId)}]`);
}

/**
 * The App's own document. Reading the mount first tells a proxy from the
 * App's own frame; with no mount yet, the locator waits for one, like every
 * step's target.
 */
export async function appDocument(page: Page, toolCallId: string): Promise<FrameLocator> {
  const mount = appMount(page, toolCallId);
  const proxied = await mount.evaluateAll(
    (mounts, proxy) => mounts.some((element) => element.hasAttribute(proxy)),
    APP_PROXY_ATTRIBUTE,
  );
  return proxied ? mount.contentFrame().frameLocator("iframe") : mount.contentFrame();
}

/**
 * A scripted step's target in the App its step names, or in host chrome with
 * `scope: "host"`. Reference points are tried in priority order testId →
 * role → text → css; `nth` disambiguates matches.
 */
export async function scriptedTarget(page: Page, toolCallId: string, target: ElementLocator): Promise<Locator> {
  const root = target.scope === "host" ? page.locator(HOST_CHROME) : await appDocument(page, toolCallId);
  let loc: Locator;
  if (target.testId) {
    loc = root.getByTestId(target.testId);
  } else if (target.role) {
    loc = root.getByRole(target.role.role as Parameters<FrameLocator["getByRole"]>[0], {
      ...(target.role.name !== undefined ? { name: target.role.name } : {}),
      ...(target.role.exact !== undefined ? { exact: target.role.exact } : {}),
    });
  } else if (target.text) {
    loc = root.getByText(target.text);
  } else if (target.css) {
    loc = root.locator(target.css);
  } else {
    throw new Error("locator must specify at least one of role/text/css/testId");
  }
  return target.nth !== undefined ? loc.nth(target.nth) : loc;
}
