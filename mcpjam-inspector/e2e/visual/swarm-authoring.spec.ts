import { expect, test } from "@chromatic-com/playwright";
import { FIXED_TIME, PROJECT_ID } from "./app-data";
import { prepareApp } from "./app-network";
import { server } from "./product-data";
import { swarmFixture } from "./swarm-data";
import { captureStableApp as captureApp } from "./stable-snapshot";

const sampleServer = { ...server, name: "Sample Amazon" };
const attachmentId = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const clients = ["ChatGPT", "Claude", "Cursor"].map((name, index) => ({
  hostId: String(index + 1).repeat(32),
  name,
  modelId: "openai/gpt-4o-mini",
  serverCount: 1,
}));

for (const theme of ["light", "dark"] as const) {
  for (const screen of ["swarm-empty", "swarm-create"]) {
    test(`product ${theme}: ${screen}`, async ({
      page,
      context,
      baseURL,
    }, testInfo) => {
      const creating = screen === "swarm-create";
      const failures = await prepareApp(
        context,
        theme,
        {
          ...swarmFixture,
          responses: {
            ...swarmFixture.responses,
            ...(creating && {
              "/api/web/flags": { flags: { "skills-enabled": true } },
            }),
          },
          queries: {
            ...swarmFixture.queries,
            ...(creating
              ? {
                  "projectEnvironments:getCapabilities": { modelMatrix: true },
                  "servers:getProjectServers": [sampleServer],
                  "servers:listForProjects": { [PROJECT_ID]: [sampleServer] },
                  "serverAttachments:listServerAttachments": [
                    {
                      _id: attachmentId,
                      name: sampleServer.name,
                      serverIds: [sampleServer._id],
                      resolvedServerNames: [sampleServer.name],
                      createdAt: FIXED_TIME,
                      updatedAt: FIXED_TIME,
                    },
                  ],
                  "hosts:listHosts": clients,
                  "hosts:getHost": null,
                }
              : { "personas:listPersonas": [] }),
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
      if (creating) {
        // Restore a populated draft to capture the same state as the design.
        await page.addInitScript(
          ({ projectId, savedAt, attachmentId, hostIds }) => {
            sessionStorage.setItem(
              "mcp-new-swarm-flow-draft",
              JSON.stringify({
                version: 1,
                projectId,
                savedAt,
                draft: {
                  step: "describe",
                  description:
                    "Simulate shoppers tracking a delayed order, returning an item, or comparing delivery options before checkout.",
                  targetState: {
                    environmentIds: [],
                    customized: true,
                    stack: {
                      hostIds,
                      serverAttachmentId: attachmentId,
                      skillSelection: null,
                      computerEnvironmentId: null,
                      modelSelection: {
                        includeClientDefaults: false,
                        explicitTargets: [
                          { modelId: "openai/gpt-4o-mini" },
                          { modelId: "anthropic/claude-sonnet-4.5" },
                        ],
                      },
                    },
                  },
                  resolvedEnvironmentIds: null,
                  resolvedEnvironments: null,
                  createdEnvOverlay: [],
                  pushIntensity: "standard",
                  reusedIds: [],
                  proposed: [],
                  launchedRuns: [],
                  runLabels: [],
                  generatingSince: null,
                  launch: {
                    flowId: null,
                    swarmId: null,
                    environmentKey: null,
                    targets: null,
                  },
                },
              }),
            );
          },
          {
            projectId: PROJECT_ID,
            savedAt: FIXED_TIME,
            attachmentId,
            hostIds: clients.map(({ hostId }) => hostId),
          },
        );
      }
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
        await expect(
          describeStep.getByTestId("new-swarm-servers-picker"),
        ).toHaveText("Sample Amazon");
        await expect(
          describeStep.getByTestId("new-swarm-skills-picker"),
        ).toBeVisible();
        await expect(
          describeStep.getByTestId("new-swarm-clients-picker"),
        ).toHaveText("ChatGPTClaudeCursor");
        await expect(
          describeStep.getByTestId("new-swarm-models-picker"),
        ).toHaveText(/Gpt 4o Mini.*Claude Sonnet 4\.5/i);
        await expect(
          describeStep.getByRole("button", { name: /^Use saved personas/ }),
        ).toBeVisible();
        await expect(
          describeStep.getByTestId("new-swarm-continue"),
        ).toBeEnabled();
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
        expect((await users.boundingBox())!.y).toBeLessThan(
          (await environment.boundingBox())!.y,
        );

        await page.setViewportSize({ width: 390, height: 844 });
        await expect(controls).toHaveCSS("grid-template-columns", /^\S+ \S+$/);
        expect(
          await environment.evaluate(
            (node) => node.scrollWidth <= node.clientWidth,
          ),
        ).toBe(true);
        const progress = page.getByRole("list", { name: "New swarm progress" });
        await expect
          .poll(() =>
            progress.evaluate((node) => node.scrollWidth <= node.clientWidth),
          )
          .toBe(true);
        expect((await users.boundingBox())!.y).toBeLessThan(
          (await environment.boundingBox())!.y,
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
