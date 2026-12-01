import { expect, test } from "@chromatic-com/playwright";
import { FIXED_TIME, PROJECT_ID } from "./app-data";
import { prepareApp } from "./app-network";
import { swarmFixture } from "./swarm-data";
import { captureStableApp as captureApp } from "./stable-snapshot";

for (const theme of ["light", "dark"] as const) {
  for (const screen of ["swarm-empty", "swarm-create"]) {
    test(`product ${theme}: ${screen}`, async ({
      page,
      context,
      baseURL,
    }, testInfo) => {
      const failures = await prepareApp(
        context,
        theme,
        {
          ...swarmFixture,
          queries: {
            ...swarmFixture.queries,
            "personas:listPersonas": [],
            "journeyRuns:getSwarmOverview": {
              runs: [],
              swarmRuns: [],
              runsConsidered: 0,
              goalCompletion: {
                gradedCount: 0,
                passedCount: 0,
                passRate: null,
                runsWithGrades: 0,
                trend: [],
              },
            },
          },
        },
        baseURL,
      );
      page.on("pageerror", (error) => failures.push(error.message));
      await page.clock.setFixedTime(FIXED_TIME);
      await page.goto(
        `/p/${PROJECT_ID}/swarms${screen === "swarm-create" ? "/new" : ""}`,
      );
      if (screen === "swarm-create") {
        const describeStep = page.getByTestId("new-swarm-describe-step");
        const heading = describeStep.getByRole("heading", {
          name: "Create a swarm",
          exact: true,
        });
        await expect(heading).toBeVisible();
        await describeStep
          .getByTestId("new-swarm-describe-input")
          .fill(
            "Travelers planning weekend walks need clear weather advice, including what to do when a city cannot be found.",
          );
        await heading.click();
      } else {
        await expect(
          page.getByRole("heading", { name: "Create your first swarm" }),
        ).toBeVisible();
      }
      await captureApp(page, testInfo, screen, theme, failures);

      if (screen === "swarm-create") {
        const environment = page.getByRole("region", { name: /^Environment/ });
        const users = page.getByRole("region", {
          name: /^How do you want to add users/,
        });
        const controls = environment.getByTestId("new-swarm-lego-strip");
        await expect(controls).toHaveCSS(
          "grid-template-columns",
          /^\S+ \S+ \S+ \S+$/,
        );
        expect((await environment.boundingBox())!.y).toBeLessThan(
          (await users.boundingBox())!.y,
        );

        await page.setViewportSize({ width: 390, height: 844 });
        await expect(controls).toHaveCSS("grid-template-columns", /^\S+$/);
        const progress = page.getByRole("list", { name: "New swarm progress" });
        await expect
          .poll(() =>
            progress.evaluate((node) => node.scrollWidth <= node.clientWidth),
          )
          .toBe(true);
        expect((await environment.boundingBox())!.y).toBeLessThan(
          (await users.boundingBox())!.y,
        );
        await page.screenshot({
          animations: "disabled",
          path: testInfo.outputPath(`${screen}-mobile-${theme}.png`),
        });
        await page.setViewportSize({ width: 320, height: 720 });
        await expect
          .poll(() =>
            progress.evaluate((node) => node.scrollWidth <= node.clientWidth),
          )
          .toBe(true);
        expect(failures).toEqual([]);
      }
    });
  }
}
