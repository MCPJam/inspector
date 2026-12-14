/**
 * A local turn's browser when the Playground's Browser pane has one open: the
 * project's local browserd session, driven through the same command transport
 * as the hosted browser, kept to the vendor's sites. The person watches the
 * turn in the pane, can take the browser over, and signs in to the vendor in
 * the pane's own profile.
 *
 * It only finds a browser the pane already started, never launches one: the
 * pane starts it once the person allows the local Browser. Without one the
 * turn launches its own window on this machine's profile.
 */
import type { WebClientVendor } from "@/shared/web-clients";
import type { BrowserAgentCommand } from "@/shared/browser-agent-contract";
import {
  findLocalBrowserSessionForProject,
  findLocalBrowserSessionForSession,
  touchLocalBrowserSession,
  type LiveLocalBrowser,
} from "../browserd/local/local-browser-session.js";
import { createHostedPageDriver } from "../../utils/harness/real-ui/hosted-driver.js";
import type { PageDriver } from "../../utils/harness/real-ui/page-driver.js";
import { sessionBrowserTransport, webClientBrowserPolicy } from "./hosted-browser.js";
import { logger } from "../../utils/logger.js";

export type FindPaneBrowser = (args: {
  projectId: string;
  chatSessionId?: string;
}) => LiveLocalBrowser | undefined;

/** The chat's own pane browser, else the project's, without starting one. */
export const findPaneBrowser: FindPaneBrowser = ({ projectId, chatSessionId }) => {
  try {
    return (
      (chatSessionId ? findLocalBrowserSessionForSession(projectId, chatSessionId) : undefined) ??
      findLocalBrowserSessionForProject(projectId)
    );
  } catch (error) {
    // A malformed id names no pane browser; the turn opens its own window.
    logger.warn("[web-clients] no pane browser for this turn", {
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
};

/** A driver on the pane's browser, kept to the vendor's sites. */
export function paneBrowserDriver(args: {
  browser: LiveLocalBrowser;
  vendor: WebClientVendor;
  sites: readonly string[];
}): { driver: PageDriver } {
  const { handle } = args.browser;
  const transport = sessionBrowserTransport({
    handle,
    sessionId: handle.bootId,
    policy: webClientBrowserPolicy(args.vendor),
  });
  const driver = createHostedPageDriver(
    (command: BrowserAgentCommand) => {
      // A turn's commands keep the pane's browser from being reaped as idle.
      touchLocalBrowserSession(handle);
      return transport(command);
    },
    { sites: args.sites },
  );
  return { driver };
}
