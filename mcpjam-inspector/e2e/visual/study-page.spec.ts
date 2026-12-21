import { expect, test } from "@chromatic-com/playwright";
import { test as playwrightTest, type Page } from "@playwright/test";
import {
  PLAYGROUND_TOOL_NAMES,
  PRODUCT_CHROME_NAMES,
} from "../../shared/playground-tool-names";
import { FIXED_TIME } from "./app-data";
import { prepareApp, type AppFixture } from "./app-network";
import {
  expectAriaBaseline,
  expectTurnBaseline,
  sendPrompt,
} from "./baselines";
import { captureStableApp } from "./stable-snapshot";
import { STUDY_PATH, studyFixture } from "./study-data";
import { ASSISTANT_TEXT, USER_PROMPT } from "./turn-data";

for (const theme of ["light", "dark"] as const) {
  test(`product ${theme}: study-page`, async ({
    page,
    context,
    baseURL,
  }, testInfo) => {
    const failures = await prepareApp(context, theme, studyFixture, baseURL);
    page.on("pageerror", (error) => failures.push(error.message));
    await page.clock.setFixedTime(FIXED_TIME);
    await page.goto(STUDY_PATH);
    // A DOM locator: the recording consent dialog hides the header from the
    // accessibility tree until the guest continues.
    await expect(page.locator("header h1")).toHaveText("ChatGPT");
    await page.getByTestId("scenario-recording-consent-continue").click();
    await expect(page.getByTestId("scenario-recording-consent")).toBeHidden();
    const turn = await sendPrompt(
      page,
      "Message…",
      USER_PROMPT,
      "/api/web/chat-v2",
    );
    await expect(page.getByText(ASSISTANT_TEXT)).toBeVisible();
    await captureStableApp(page, testInfo, "study-page", theme, failures);
    if (theme === "light") {
      expectTurnBaseline(turn, "study-page");
      await expectAriaBaseline(page, "study-page");
    }
  });
}

/**
 * The study link with `study-frame` and `client-page-user-testing` on: the
 * client page in the frame's stage. The fixture doesn't answer the
 * Playground's repeat-prompt search, so a tester's page that ran it fails.
 */
function clientPageStudy(bootstrap: (study: Record<string, unknown>) => object) {
  const { responses } = studyFixture;
  const redeem = responses?.["/api/web/scenarios/redeem"] as {
    bootstrap: Record<string, unknown>;
  };
  const fixture: Partial<AppFixture> = {
    ...studyFixture,
    actions: {},
    responses: {
      ...responses,
      "/api/web/flags": {
        flags: { "study-frame": true, "client-page-user-testing": true },
      },
      "/api/web/scenarios/redeem": {
        ...redeem,
        bootstrap: bootstrap(redeem.bootstrap),
      },
    },
  };
  return fixture;
}

/** The client's own parts, and no Playground tool or MCPJam chrome. */
async function expectOnlyTheClient(page: Page) {
  const conversation = page.getByRole("region", { name: "Conversation" });
  await expect(conversation).toBeVisible();
  await expect(
    conversation.getByRole("textbox", { name: "Message…" }),
  ).toBeVisible();
  await expect(page.locator("main [data-client-page]")).toHaveCount(1);
  for (const { role, name } of [
    ...Object.values(PLAYGROUND_TOOL_NAMES).flat(),
    ...PRODUCT_CHROME_NAMES,
  ]) {
    const exact = typeof name === "string";
    const found = role
      ? page.getByRole(role, { name, exact })
      : page.getByText(name, { exact });
    await expect(found, `${role ?? "text"} ${String(name)}`).toHaveCount(0);
  }
}

async function takeTheStudy(page: Page) {
  await page.clock.setFixedTime(FIXED_TIME);
  await page.goto(STUDY_PATH);
  // The recording notice takes the stage; the client page isn't mounted yet.
  await expect(
    page.getByRole("main").getByRole("heading", {
      name: "This session will be recorded",
    }),
  ).toBeVisible();
  await expect(page.locator("[data-client-page]")).toHaveCount(0);
  await page.getByRole("button", { name: "Continue" }).click();
  await sendPrompt(page, "Message…", USER_PROMPT, "/api/web/chat-v2");
  await expect(page.getByText(ASSISTANT_TEXT)).toBeVisible();
}

// Accessibility checks, not screens: plain Playwright, so they write no
// Chromatic archive (`scripts/visual/check-app-archives.mjs` expects one per
// registered screen and theme).
playwrightTest(
  "product light: study-page on the client page",
  async ({ page, context, baseURL }) => {
    const failures = await prepareApp(
      context,
      "light",
      clientPageStudy((study) => study),
      baseURL,
    );
    page.on("pageerror", (error) => failures.push(error.message));
    await takeTheStudy(page);
    await expectOnlyTheClient(page);
    // The study keeps its bar around the page.
    await expect(page.getByRole("banner").getByRole("heading")).toHaveText(
      "ChatGPT",
    );
    expect(failures).toEqual([]);
  },
);

playwrightTest(
  "product light: study-page on the client page without optional context",
  async ({ page, context, baseURL }) => {
    const failures = await prepareApp(
      context,
      "light",
      clientPageStudy(({ chatUi: _tasksAndRating, ...study }) => study),
      baseURL,
    );
    page.on("pageerror", (error) => failures.push(error.message));
    await takeTheStudy(page);
    await expectOnlyTheClient(page);
    expect(failures).toEqual([]);
  },
);
