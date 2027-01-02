import { expect, test } from "@playwright/test";
import { PROJECT_ID } from "../visual/app-data";
import { prepareApp } from "../visual/app-network";
import { sendPrompt } from "../visual/baselines";
import { ASSISTANT_TEXT, USER_PROMPT } from "../visual/turn-data";
import { COMPOSER, HOSTED, LOCAL, localPlaygroundFixture, playgroundFixture } from "./fixture";
import { firstOf, held, judge } from "./verdict";

const playground = `/p/${PROJECT_ID}/playground`;

test("PH-01 a Trace that cannot load keeps the Playground usable", async ({ page, context }) => {
  const composer = page.getByRole("textbox", { name: COMPOSER });
  await judge(
    page,
    async () => {
      await prepareApp(context, "light", playgroundFixture(), HOSTED);
      await page.goto(HOSTED + playground);
      await expect(page.getByRole("button", { name: "Servers Weather" })).toBeVisible();
      await sendPrompt(page, COMPOSER, USER_PROMPT, "/api/web/chat-v2");
      await expect(page.getByText(ASSISTANT_TEXT)).toBeVisible();
      // A tab from before a deploy asks for a chunk the server no longer has.
      await page.route(/\/assets\/trace-timeline-[^/]+\.js$/, (route) => route.abort());
      const chunk = page.waitForEvent("requestfailed", (request) => request.url().includes("/trace-timeline-"));
      await page.getByRole("button", { name: "Trace", exact: true }).click();
      await chunk;
    },
    () =>
      firstOf({
        symptom: async () => (await composer.count()) === 0,
        healthy: async () =>
          (await composer.isVisible()) &&
          (await page.getByRole("main").getByRole("button", { name: "Refresh", exact: true }).isVisible()),
      }),
  );
});

test("PH-02 the Playground starts after the first guest request hangs", async ({ page, context }) => {
  let requests = 0;
  await judge(
    page,
    async () => {
      await prepareApp(context, "light", {}, LOCAL);
      await page.route("**/api/web/guest-session", (route) => {
        // The relay accepted the first request and never answered it.
        if (requests++ > 0) return route.fallback();
      });
      await page.goto(LOCAL + playground, { waitUntil: "commit" });
      await expect.poll(() => requests).toBe(1);
    },
    async () => {
      const started = Date.now();
      return firstOf(
        {
          healthy: async () => requests > 1 && (await page.getByRole("textbox", { name: /prompt/i }).count()) > 0,
          // The fix gives up on a request after 12 s; the page itself after 30.
          symptom: async () => requests === 1 && Date.now() - started > 30_000,
        },
        40_000,
      );
    },
  );
});

test("PH-03 an old status list leaves a newly connected server connected", async ({ page, context }) => {
  const tools = page.getByRole("button", { name: "Servers Weather" });
  const status = held<void>();
  await judge(
    page,
    async () => {
      await prepareApp(context, "light", localPlaygroundFixture(), LOCAL);
      let asked = 0;
      await page.route("**/api/mcp/servers", async (route) => {
        if (asked++ === 0) await status.reply;
        await route.fallback();
      });
      await page.goto(LOCAL + playground);
      await expect(tools).toBeVisible();
      expect(asked, "the startup status list is still on its way").toBeGreaterThan(0);
    },
    async () => {
      const late = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/mcp/servers");
      status.release();
      await late;
      // The reply lands in the page a few frames after the network sees it.
      await page.waitForTimeout(1_000);
      return firstOf({
        symptom: async () => page.getByText("No server connected yet.").isVisible(),
        healthy: async () => tools.isVisible(),
      });
    },
  );
});
