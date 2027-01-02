import { expect, test, type Locator, type Page } from "@playwright/test";

export type Verdict = "healthy" | "symptom";

/**
 * Judge one case. `reach` opens the Playground and sets the case up; `observe`
 * says whether the documented symptom is on screen. Only `observe` can produce
 * a detection. Anything that goes wrong before it, such as a page that never
 * starts, is reported as inconclusive and must not be counted.
 */
export async function judge(
  page: Page,
  reach: () => Promise<void>,
  observe: () => Promise<Verdict>,
) {
  const info = test.info();
  const record = (verdict: string) => info.annotations.push({ type: "verdict", description: verdict });
  let verdict: Verdict;
  try {
    await test.step("setup", reach);
    verdict = await test.step("observe", observe);
  } catch (error) {
    record("inconclusive");
    throw error;
  } finally {
    await info.attach("screen", { body: await page.screenshot(), contentType: "image/png" });
    await info.attach("page", { body: await page.locator("body").ariaSnapshot(), contentType: "text/plain" });
  }
  record(verdict);
  expect(verdict, "the Playground shows the recorded failure").toBe("healthy");
}

/** Whichever outcome appears first; neither within the time is inconclusive. */
export async function firstOf(
  outcomes: Record<Verdict, () => Promise<boolean>>,
  timeout = 15_000,
): Promise<Verdict> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await outcomes.symptom()) return "symptom";
    if (await outcomes.healthy()) return "healthy";
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Neither the recorded failure nor the healthy outcome appeared");
}

/** A reply that waits until the case lets it go. */
export function held<T>() {
  let release!: (value: T) => void;
  const reply = new Promise<T>((resolve) => (release = resolve));
  return { reply, release };
}

/**
 * Whether a connected server drops in the 3 s after `release`. Auto-connect can
 * bring it back within 50 ms, too fast to see, so a new connect counts too.
 */
export async function dropsAfter(page: Page, connected: Locator, release: () => void): Promise<Verdict> {
  let reconnects = 0;
  let drops = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/mcp/servers/reconnect") reconnects++;
  });
  release();
  const end = Date.now() + 3_000;
  while (Date.now() < end) {
    if (!(await connected.isVisible())) drops++;
    await page.waitForTimeout(50);
  }
  test.info().annotations.push({
    type: "measured",
    description: `${drops ? "seen disconnected" : "never seen disconnected"}, ${reconnects} reconnects`,
  });
  return drops + reconnects > 0 ? "symptom" : "healthy";
}
