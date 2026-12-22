import { expect, test } from "@chromatic-com/playwright";
import { FIXED_TIME } from "./app-data";
import { prepareApp } from "./app-network";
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
