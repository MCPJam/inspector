import { expect, test } from "@chromatic-com/playwright";
import { expectAriaBaseline } from "./baselines";
import {
  openRunPage,
  RUN_PAGE_VIEWPORT,
  type RunPageLayout,
} from "./run-page-fixture";
import { captureStableApp } from "./stable-snapshot";

// The run page has no turn request to keep: its composer is disabled, and the
// harness, not the page, sends the run's turns.
const layouts: RunPageLayout[] = ["legacy", "decision", "shared"];

for (const theme of ["light", "dark"] as const) {
  for (const layout of layouts) {
    const screen = `run-page-${layout}`;
    test(`product ${theme}: ${screen}`, async ({ page, context }, testInfo) => {
      await page.setViewportSize(RUN_PAGE_VIEWPORT);
      const failures = await openRunPage(page, context, layout, theme);
      await expect(
        page.getByText(
          "It is sunny and 18°C in San Francisco. A light jacket should be enough for your walk.",
        ),
      ).toBeVisible();
      if (layout !== "decision")
        await expect(
          page
            .frameLocator("#mcpjam-widget-root iframe:not([hidden])")
            .getByRole("heading", { name: "San Francisco" }),
        ).toBeVisible();
      if (layout !== "legacy")
        await expect(
          page
            .getByRole("region", { name: "Pending client action" })
            .getByRole("button", { name: "Approve" }),
        ).toBeVisible();
      await captureStableApp(
        page,
        testInfo,
        screen,
        theme,
        failures,
        // The model's legacy page themes its own root, not the document.
        layout === "legacy" ? page.locator("#mcpjam-widget-root") : undefined,
      );
      if (theme === "light") await expectAriaBaseline(page, screen);
    });
  }
}
