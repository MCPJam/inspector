import { expect, test } from "@chromatic-com/playwright";
import { FIXED_TIME, PROJECT_ID } from "./app-data";
import { prepareApp } from "./app-network";
import { captureApp } from "./snapshot";
import { SWARM_FIXTURE_GOAL, swarmFixture } from "./swarm-data";

for (const theme of ["light", "dark"] as const) {
  for (const screen of ["swarm-overview", "swarm-personas", "swarm-sessions"]) {
    test(`product ${theme}: ${screen}`, async ({
      page,
      context,
      baseURL,
    }, testInfo) => {
      const failures = await prepareApp(context, theme, swarmFixture, baseURL);
      page.on("pageerror", (error) => failures.push(error.message));
      await page.clock.setFixedTime(FIXED_TIME);
      if (screen === "swarm-sessions") {
        await page.addInitScript(() => {
          localStorage.setItem("mcpjam:conformance-spotlight:status", "dismissed");
        });
      }
      await page.goto(`/p/${PROJECT_ID}/swarms`);
      await expect(
        page
          .getByRole("complementary", { name: "Run history" })
          .getByTestId("swarm-overview-run-row")
          .filter({ hasText: "Weather Tools" }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Weather Tools", exact: true }),
      ).toBeVisible();
      if (screen === "swarm-overview") {
        const report = page.getByTestId("swarm-overview-report");
        await expect(
          report.getByText("3/3 completed", { exact: true }),
        ).toBeVisible();
        await expect(
          report.getByText("2/3 passed", { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByText("3/3 sessions completed", { exact: true }),
        ).toBeVisible();
      } else if (screen === "swarm-personas") {
        await page
          .getByRole("button", { name: "Personas", exact: true })
          .click();
        await expect(
          page
            .getByText(SWARM_FIXTURE_GOAL, { exact: true })
            .first(),
        ).toBeVisible();
        await expect(
          page.getByRole("tab", { name: "Configuration", exact: true }),
        ).toHaveAttribute("aria-selected", "true");
      } else if (screen === "swarm-sessions") {
        await page
          .getByRole("button", { name: "Sessions", exact: true })
          .click();
        await expect(
          page.getByRole("complementary", { name: "Session history" }),
        ).toBeVisible();
        await page
          .getByRole("region", { name: "Sessions in this run" })
          .getByRole("button", {
            name: /What is the weather in an unknown city\?/,
          })
          .click();
        await expect(
          page.getByText("Which city should I look up?", { exact: true }),
        ).toBeVisible();
        const goalScore = page.getByRole("button", { name: /^Goal score/ });
        await goalScore.click();
        const goalDetails = page.getByRole("dialog", {
          name: "Goal score details",
        });
        await expect(
          goalDetails.getByText(SWARM_FIXTURE_GOAL, { exact: true }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(goalScore).toBeFocused();
        await expect(
          page.getByText("P95", { exact: true }),
        ).toBeVisible();
        const metrics = page.getByRole("region", { name: "Session metrics" });
        const labels = await Promise.all(
          ["Tool errors", "Latency", "Tool calls", "Tokens", "Goal score"].map(
            (label) => metrics.getByText(label, { exact: true }).boundingBox(),
          ),
        );
        expect(new Set(labels.map((label) => label?.y)).size).toBe(1);
      }
      await captureApp(page, testInfo, screen, theme, failures);
    });
  }
}
