import { createFixtureWebPageModule } from "../../utils/harness/real-ui/fixture-web.js";
import { createPlaywrightDriver } from "../../utils/harness/real-ui/playwright-driver.js";
import type { WebClientEnvironment } from "./web-client-environment.js";

/** Only the vendor website runs locally. The QA runner owns its loopback listener. */
export function fixtureVendor(
  env: NodeJS.ProcessEnv,
  frontDesk: import("./front-desk.js").FrontDesk | undefined,
): (hosted: WebClientEnvironment) => WebClientEnvironment {
  const port = env.MCPJAM_QA_FIXTURE_VENDOR ?? "";
  if (
    env.ENVIRONMENT !== "local" ||
    env.VITE_MCPJAM_HOSTED_MODE !== "true" ||
    !env.MCPJAM_FEATURE_FLAGS_FILE ||
    !/^[1-9]\d{3,4}$/.test(port) ||
    Number(port) < 1024 ||
    Number(port) > 65535 ||
    !frontDesk
  ) {
    throw new Error("The fixture vendor requires a local hosted QA profile, a loopback port and the front desk.");
  }
  const origin = `http://127.0.0.1:${port}`;
  const pageModule = createFixtureWebPageModule(origin);
  return (hosted) => ({
    ...hosted,
    pageModule,
    async ensureConnector(request) {
      if (request.auth !== "oauth") throw new Error("The fixture vendor requires OAuth.");
      return hosted.ensureConnector(request);
    },
    async openBrowser({ accountEmail = "runner@example.com" }) {
      const { chromium } = await import("playwright");
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage();
        const driver = await createPlaywrightDriver(page, { sites: pageModule.sites });
        await driver.navigate(`${origin}/sign-in?as=${encodeURIComponent(accountEmail)}`);
        return { driver, close: () => browser.close() };
      } catch (error) {
        await browser.close();
        throw error;
      }
    },
  });
}
