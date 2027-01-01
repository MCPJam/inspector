import { app } from "electron";
import { installChromiumInElectron } from "../server/utils/electron-chromium-install.js";
import { isChromiumInstalled } from "../server/utils/browser-rendering-setup.js";

/**
 * `MCPJAM_PACKAGED_SMOKE=chromium` installs Playwright's Chromium through the
 * desktop installer, checks it, prints one JSON line and quits. It runs the
 * packaged app's real fuses, asar and utility process, which unit tests
 * can't, so CI catches a Playwright upgrade that breaks the installer.
 *
 * Returns true when it took over the launch.
 */
export async function runPackagedSmokeIfRequested(
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  if (env.MCPJAM_PACKAGED_SMOKE !== "chromium") return false;
  let lastPercent = -1;
  const result: Record<string, unknown> = { smoke: "chromium" };
  try {
    await installChromiumInElectron((percent) => {
      if (percent >= lastPercent + 10 || percent === 100) {
        lastPercent = percent;
        process.stdout.write(`[smoke] download ${percent}%\n`);
      }
    });
    result.installed = await isChromiumInstalled();
  } catch (error) {
    result.installed = false;
    result.error = error instanceof Error ? error.message : String(error);
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  app.exit(result.installed ? 0 : 1);
  return true;
}
