/** Looking at the screens an interrupted action leaves behind. */
import { expect, type Page } from "@playwright/test";
import {
  COMPOSER,
  otherThan,
  violations,
  type Expected,
  type Project,
} from "./invariants";

export const serverSwitch = (page: Page) =>
  page.getByRole("main").getByRole("switch").nth(1);
export const nav = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).click();

/** The Connect screen lists this project's server and not the other's. */
async function expectServers(page: Page, project: Project) {
  const main = page.getByRole("main").first();
  await expect(main.getByText(project.serverName).first()).toBeVisible();
  await expect(main.getByText(otherThan(project).serverName)).toHaveCount(0);
}

/** Go to Connect and judge that screen too. */
export async function visitConnect(
  page: Page,
  project: Project,
  quiet: () => Promise<void>,
) {
  await nav(page, "Connect");
  await expectServers(page, project);
  await quiet();
  return violations(page, { project, warned: true });
}

/**
 * Judge the screen the interruption left, as it is. The draft and the answer
 * live on the Playground, so a person left elsewhere goes there, and that
 * screen is judged as well.
 */
export async function judgeLeft(
  page: Page,
  expected: Expected,
  quiet: () => Promise<void>,
) {
  const composer = page.getByPlaceholder(COMPOSER);
  await expect(composer.or(serverSwitch(page)).first()).toBeVisible();
  const found = await violations(page, expected);
  if (!(await composer.count())) {
    await nav(page, "Playground");
    await expect(composer).toBeVisible();
    await quiet();
    found.push(...(await violations(page, expected)));
  }
  return found;
}
