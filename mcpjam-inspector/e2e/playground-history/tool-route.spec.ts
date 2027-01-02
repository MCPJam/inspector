import { expect, test } from "@playwright/test";
import { PROJECT_ID } from "../visual/app-data";
import { prepareApp } from "../visual/app-network";
import { HOSTED, playgroundFixture } from "./fixture";
import { firstOf, judge } from "./verdict";

// The failure control. `PLAYGROUND_BREAK=tool-route` takes away the route that
// runs a tool, and nothing else; this case has to fail then and pass without it.
const broken = process.env.PLAYGROUND_BREAK === "tool-route";

test("PC-01 running a tool in the Playground shows its result", async ({ page, context }) => {
  let runs = 0;
  await judge(
    page,
    async () => {
      await prepareApp(context, "light", playgroundFixture(), HOSTED);
      await page.route("**/api/web/tools/execute", (route) => {
        runs++;
        return broken
          ? route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Not found" } })
          : route.fallback();
      });
      await page.goto(`${HOSTED}/p/${PROJECT_ID}/playground`);
      await page.getByRole("button", { name: /^get_weather/ }).click();
      await page.getByRole("textbox", { name: /city/i }).fill("San Francisco");
      await page.getByRole("button", { name: "Run", exact: true }).click();
      await expect.poll(() => runs).toBe(1);
    },
    () =>
      firstOf({
        healthy: async () => page.getByRole("paragraph").filter({ hasText: "San Francisco: 18°C, sunny" }).isVisible(),
        symptom: async () => page.getByText(/not found/i).first().isVisible(),
      }),
  );
});
