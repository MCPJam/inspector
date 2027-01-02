/**
 * Connect, run a tool, chat and switch projects, each interrupted while its
 * reply is held: back, reload, double click and a project switch.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { openApp, startInspector } from "./app";
import { ALPHA, APP_ORIGIN, BACKEND_PORT, BETA } from "./data";
import {
  COMPOSER,
  countActions,
  DRAFT,
  violations,
  type Project,
} from "./invariants";
import { Journal } from "./journal";
import { StandIn } from "./stand-in";

const STEPS = ["connect", "tool", "chat", "switch"] as const;
const INTERRUPTIONS = ["back", "reload", "double", "switch"] as const;
type Step = (typeof STEPS)[number];

/**
 * What each cell ends with today: the project on screen, whether the answer is
 * still shown, and the rules the product breaks. A broken rule listed here is
 * a reported defect awaiting a decision, not an accepted behaviour: the cell
 * fails as soon as the product does anything else, fixed or newly broken.
 */
const EXPECTED: Record<string, Outcome> = JSON.parse(
  readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "expected.json"),
    "utf8",
  ),
);
type Outcome = { project: string; answer: boolean | null; broken: string[] };

/** Nothing has reached the stand-in for a while: the server is done. */
const quiet = () =>
  expect.poll(() => Date.now() - standIn.lastAt > 700).toBe(true);

const recordings = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "recordings",
);
const recording = process.env.INTERRUPT_RECORD === "1";
const standIn = new StandIn();

test.beforeAll(() => standIn.start(BACKEND_PORT));
test.afterAll(() => standIn.stop());

const serverSwitch = (page: Page) =>
  page.getByRole("main").getByRole("switch").nth(1);
const nav = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).click();

async function switchTo(page: Page, project: Project, clicks = 1) {
  await page.getByRole("button", { name: /^Switch context:/ }).click();
  await page
    .getByRole("button", { name: new RegExp(`^\\S ${project.name}$`) })
    .click({ clickCount: clicks });
}

async function connect(page: Page) {
  await nav(page, "Connect");
  await serverSwitch(page).click();
  await expect(
    page.getByText("Connected", { exact: false }).first(),
  ).toBeVisible();
  await expect(serverSwitch(page)).toBeChecked();
  await nav(page, "Playground");
  await expect(page.getByText(ALPHA.tool).first()).toBeVisible();
}

/** Bring the step to the point where one click sends it. */
async function arrange(page: Page, step: Step) {
  await page.goto(`${APP_ORIGIN}/p/${ALPHA.id}/playground`);
  await page.getByRole("button", { name: "Not now" }).click();
  const composer = page.getByPlaceholder(COMPOSER);
  if (step === "connect") {
    await composer.fill(DRAFT);
    await nav(page, "Connect");
    return serverSwitch(page);
  }
  await connect(page);
  if (step === "chat") {
    await composer.fill("question from alpha");
    return page.getByRole("button", { name: "Send message" });
  }
  await composer.fill(DRAFT);
  if (step === "tool") {
    await page.getByText(ALPHA.tool).first().click();
    await page.getByPlaceholder("Enter text").fill("ping");
    return page.getByRole("button", { name: "Run", exact: true });
  }
  await page.getByRole("button", { name: /^Switch context:/ }).click();
  return page.getByRole("button", { name: new RegExp(`^\\S ${BETA.name}$`) });
}

const ANSWERS: Partial<Record<Step, string>> = {
  tool: "Alpha project echoed ping",
  chat: "Reply to: question from alpha",
};
const ACTION_URL: Partial<Record<Step, RegExp>> = {
  connect: /\/api\/mcp\/(connect|servers\/reconnect)$/,
  tool: /\/api\/mcp\/tools\/execute$/,
  chat: /\/api\/mcp\/chat-v2$/,
};

for (const step of STEPS) {
  for (const interruption of INTERRUPTIONS) {
    const cell = `${step}-${interruption}`;
    test(cell, async ({ page, context }) => {
      const file = path.join(recordings, `${cell}.json`);
      if (!recording)
        expect(existsSync(file), `No recording ${file}`).toBe(true);
      const journal = new Journal(
        recording ? null : JSON.parse(readFileSync(file, "utf8")),
      );
      standIn.reset(journal);
      const app = await startInspector();
      try {
        const problems = await openApp(context, standIn);
        let warned = false;
        page.on("dialog", (dialog) => {
          warned = true;
          void dialog.accept();
        });
        const trigger = await arrange(page, step);
        const url = ACTION_URL[step];
        const actions = url ? countActions(page, url) : null;
        const hold = standIn.hold(step);
        if (interruption === "double") await trigger.dblclick();
        else await trigger.click();
        await hold.arrived;
        // A draft typed while the chat answer is still due.
        if (step === "chat") await page.getByPlaceholder(COMPOSER).fill(DRAFT);

        const switcher = page.getByRole("button", { name: /^Switch context:/ });
        if (interruption === "back") await page.goBack();
        if (interruption === "reload") await page.reload();
        if (interruption === "switch") {
          if (step === "switch") {
            // The switcher is disabled while a project loads, so the only
            // second switch left is the other project's own address.
            await expect(page.locator("button:disabled").first()).toBeVisible();
            await expect(switcher).toHaveCount(0);
            await page.goto(`${APP_ORIGIN}/p/${ALPHA.id}/playground`);
          } else await switchTo(page, BETA);
        }
        // The reply is to arrive after the switch has landed, not during it.
        if (interruption === "switch" && step !== "switch")
          await expect(switcher).toHaveAttribute("aria-label", /Beta project$/);
        hold.release();
        // A reload or a new address drops the old page's request with it.
        const dropped =
          interruption === "reload" ||
          (step === "switch" && interruption === "switch");
        if (actions && !dropped)
          await expect.poll(actions.settled).toBeGreaterThanOrEqual(1);
        await expect(switcher).toBeVisible();
        await quiet();
        // The draft and the answer live on the Playground: go back to look.
        const composer = page.getByPlaceholder(COMPOSER);
        if (!(await composer.count())) await nav(page, "Playground");
        await expect(composer).toBeVisible();
        await quiet();

        const onPath = new URL(page.url()).pathname;
        const project = onPath.startsWith(`/p/${ALPHA.id}/`) ? ALPHA : BETA;
        const text = ANSWERS[step];
        const shown = text
          ? (await page.getByRole("main").first().innerText()).includes(text)
          : null;
        const broken = await violations(page, {
          project,
          warned,
          ...(text
            ? {
                answer: {
                  text,
                  from: ALPHA,
                  shown: shown! && project === ALPHA,
                },
              }
            : {}),
        });
        const outcome: Outcome = {
          project: project.slug,
          answer: shown,
          broken: broken.map((line) => line.split(":")[0]).sort(),
        };
        console.log(cell, JSON.stringify(outcome), broken.join("; "));
        if (actions) expect(actions.sent(), "one send per action").toBe(1);
        expect(problems).toEqual([]);
        expect(standIn.unexpected).toEqual([]);
        expect(app.blocked()).toEqual([]);

        if (recording) {
          mkdirSync(recordings, { recursive: true });
          writeFileSync(file, JSON.stringify(journal.entries, null, 1) + "\n");
          console.log("OUTCOME", JSON.stringify({ [cell]: outcome }));
        } else {
          expect(journal.finish()).toEqual([]);
          for (const line of broken)
            test
              .info()
              .annotations.push({ type: "known defect", description: line });
          expect(outcome).toEqual(EXPECTED[cell]);
        }
      } finally {
        app.stop();
      }
    });
  }
}
