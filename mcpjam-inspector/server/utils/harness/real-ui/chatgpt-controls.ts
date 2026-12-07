import type { PageDriver } from "./page-driver.js";
import { cssString, pageChanged, waitVisibleUnlessBlocked, type SiteChecks, type StepContext, type RealUiStep } from "./page-module.js";

export const CHATGPT_CHALLENGE = 'iframe[src*="arkoselabs"], iframe[src*="challenges.cloudflare.com"]';
/** The composer the live site showed a signed-in account. */
export const CHATGPT_COMPOSER = '[contenteditable="true"][aria-label="Ask ChatGPT"]';
export const CHATGPT_CHECKS: SiteChecks = { challengeSelectors: [CHATGPT_CHALLENGE], appSelectors: [CHATGPT_COMPOSER] };

export const exactRole = (kind: string, name: string) => `role=${kind}[name="${cssString(name)}"s]`;
export const waitForControl = (driver: PageDriver, selector: string, ctx: StepContext, what: string, step: RealUiStep) =>
  waitVisibleUnlessBlocked(driver, selector, ctx, { ...CHATGPT_CHECKS, what, step });

/** Settings exposes the account identity in the hosted browser's supported page UI. */
export async function readChatGptAccount(driver: PageDriver, ctx: StepContext) {
  const profile = exactRole("button", "Open profile menu");
  if ((await driver.readText(profile)) === undefined) {
    const sidebar = exactRole("button", "Show sidebar");
    await waitForControl(driver, sidebar, ctx, "the account sidebar", "sign_in_check");
    await driver.click(sidebar);
  }
  await waitForControl(driver, profile, ctx, "the account menu", "sign_in_check");
  await driver.click(profile);
  const settings = exactRole("menuitem", "Settings");
  await waitForControl(driver, settings, ctx, "Settings", "sign_in_check");
  await driver.click(settings);
  const account = `role=dialog >> ${exactRole("button", "Account")}`;
  await waitForControl(driver, account, ctx, "Account settings", "sign_in_check");
  await driver.click(account);
  const identity = "role=dialog >> text=/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/";
  await waitForControl(driver, identity, ctx, "the signed-in account email", "sign_in_check");
  const email = await driver.readText(identity);
  if (!email) throw pageChanged("sign_in_check", "ChatGPT did not show the account email.");
  await driver.click(exactRole("button", "Close dialog"));
  return { email };
}
