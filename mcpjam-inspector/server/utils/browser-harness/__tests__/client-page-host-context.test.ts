/**
 * V17, in real Chromium: an App reports the same host context in the
 * Playground and in a swarm run on the client page, for the same client. The
 * run presents its client through the Playground's resolver and hands it to
 * the renderer as the Playground hands a saved client (`SavedClientProvider`
 * with its profile, as a Compare lane on a saved client does). So the same
 * renderer, given the client's own saved context the Playground way, must
 * report what it reports for the run's presentation of it.
 *
 * V14: off the client page, a run's App gets today's host context.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { PresentedHostContext } from "../../../../shared/client-presentation/host-context";
import { resolveClientPresentation } from "../../../../shared/client-presentation/resolve";
import { isChromiumInstalled } from "../../mcp-app-browser-harness";
import { appDocument } from "../app-frames";
import type { ClientPageClient } from "../client-page-run";
import {
  appDocumentHtml,
  HOST_CONTEXT_APP,
  openRunPage,
  type RunPageFixture,
} from "./client-page-fixture";

const CHROMIUM_AVAILABLE = await isChromiumInstalled();

/** What the client saved, with a mode outside its own list for both sides to clamp. */
const SAVED: PresentedHostContext = {
  theme: "dark",
  displayMode: "pip",
  availableDisplayModes: ["fullscreen", "inline"],
  locale: "fr-FR",
  timeZone: "Europe/Paris",
  platform: "desktop",
  deviceCapabilities: { touch: true },
  safeAreaInsets: { top: 12, right: 0, bottom: 4, left: 0 },
  styles: { variables: { "--color-background-primary": "#ffffff" } },
};
const CLIENT = {
  hostStyle: "chatgpt",
  mcpProfile: { profileVersion: 1 as const },
  hostContext: SAVED,
};

/** What V17 compares: everything but the browser's own user agent and the tool. */
const COMPARED = [
  "theme",
  "displayMode",
  "availableDisplayModes",
  "locale",
  "timeZone",
  "platform",
  "deviceCapabilities",
  "safeAreaInsets",
  "styles",
] as const;

const opened: RunPageFixture[] = [];
afterEach(async () => {
  while (opened.length) await opened.pop()!.harness.dispose();
});

/** The host context the fixture App reports on a run page. */
async function reportedHostContext(clientPage?: { client?: ClientPageClient }) {
  const fixture = await openRunPage({
    appHtml: await appDocumentHtml(HOST_CONTEXT_APP),
    hostStyle: CLIENT.hostStyle,
    ...(clientPage && { clientPage }),
  });
  opened.push(fixture);
  const text = await (await appDocument(fixture.page, "app"))
    .locator("#context")
    .textContent();
  return JSON.parse(text ?? "null") as Record<string, unknown>;
}

function compared(context: Record<string, unknown>) {
  return Object.fromEntries(COMPARED.map((key) => [key, context[key]]));
}

describe.skipIf(!CHROMIUM_AVAILABLE)("an App's host context on the run page", () => {
  it("V17: is the Playground's for the same client, from what the client saved", async () => {
    const run = await reportedHostContext({
      client: {
        mcpProfile: CLIENT.mcpProfile,
        hostContext: resolveClientPresentation(CLIENT, "swarms").hostContext,
      },
    });
    const playground = await reportedHostContext({
      client: { mcpProfile: CLIENT.mcpProfile, hostContext: SAVED },
    });

    expect(compared(run)).toEqual(compared(playground));
    // The client's own values, not the defaults a run had before.
    expect(run).toMatchObject({
      theme: "dark",
      displayMode: "fullscreen",
      locale: "fr-FR",
      timeZone: "Europe/Paris",
      platform: "desktop",
      deviceCapabilities: { touch: true },
      safeAreaInsets: { top: 12, right: 0, bottom: 4, left: 0 },
      styles: {
        variables: expect.objectContaining({
          "--color-background-primary": "#ffffff",
        }),
      },
    });
  }, 90_000);

  it("V14: off the client page, is today's: the theme the run's look sets, and no more", async () => {
    expect(await reportedHostContext()).toEqual({
      "openai/modelContext": null,
    });
  }, 60_000);
});
