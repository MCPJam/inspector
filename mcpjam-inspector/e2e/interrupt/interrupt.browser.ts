/**
 * Connect, run a tool, chat and switch projects, each interrupted while its
 * reply is held: back, reload, double click and a project switch.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { ABORTED, failure, openApp, startInspector, watchActions } from "./app";
import { ALPHA, APP_ORIGIN, BACKEND_PORT, BETA } from "./data";
import {
  COMPOSER,
  countActions,
  DRAFT,
  keptTurns,
  violations,
  type Project,
} from "./invariants";
import { Journal } from "./journal";
import { judgeLeft, nav, serverSwitch, visitConnect } from "./screens";
import { StandIn } from "./stand-in";

const STEPS = ["connect", "tool", "chat", "switch"] as const;
const INTERRUPTIONS = ["back", "reload", "double", "switch"] as const;
type Step = (typeof STEPS)[number];

/**
 * What each cell ends with today: where the interruption left the screen, what
 * was there and on the way back, what the backend was handed, and the rules the product breaks. A broken rule listed here is
 * a reported defect awaiting a decision, not an accepted behaviour: the cell
 * fails as soon as the product does anything else, fixed or newly broken.
 */
const EXPECTED: Record<string, Outcome> = JSON.parse(
  readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "expected.json"),
    "utf8",
  ),
);
type Outcome = {
  /** The project on screen once the interruption is over. */
  project: string;
  /** That screen shows the answer; null: none due. */
  shownThere: boolean | null;
  /** Alpha's server is still connected once back on Alpha. */
  connected: boolean;
  /** How the interrupted action was answered; null: the step sends none. */
  reply: string | null;
  /** The answer is on Alpha's Playground once back there; null: none due. */
  answer: boolean | null;
  /** Every chat turn the backend was handed to keep, by project, in order. */
  stored: string[];
  broken: string[];
};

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
        const answers = watchActions(context);
        let warned = false;
        page.on("dialog", (dialog) => {
          warned = true;
          void dialog.accept();
        });
        const trigger = await arrange(page, step);
        const url = ACTION_URL[step];
        const actions = url ? countActions(page, url) : null;
        const hold = standIn.hold(step);
        // The chat reply's headers are sent before the model answers, so the
        // page has them before it is interrupted, not in a race with it.
        const headers =
          step === "chat" ? page.waitForResponse(url!) : Promise.resolve();
        if (interruption === "double") await trigger.dblclick();
        else await trigger.click();
        await hold.arrived;
        await headers;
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
        // An interrupted chat turn is answered only once the server has
        // noticed, so the reply never races the abort.
        if (step === "chat" && interruption !== "double")
          await expect
            .poll(hold.dropped, "the server gave up on the model turn")
            .toBe(true);
        hold.release();
        // A reload or a new address drops the old page's request with it.
        const dropped =
          interruption === "reload" ||
          (step === "switch" && interruption === "switch");
        if (actions && !dropped)
          await expect.poll(actions.settled).toBeGreaterThanOrEqual(1);
        await expect(switcher).toBeVisible();
        await quiet();
        const composer = page.getByPlaceholder(COMPOSER);
        const onScreen = () =>
          new URL(page.url()).pathname.startsWith(`/p/${ALPHA.id}/`)
            ? ALPHA
            : BETA;
        const project = onScreen();
        const text = ANSWERS[step];
        const storedIn = standIn.stored
          .filter((s) => text && s.turn.includes(text))
          .map((s) => s.projectId);
        const answer = text ? { text, from: ALPHA, storedIn } : undefined;
        const shows = async () =>
          text
            ? (await page.getByRole("main").first().innerText()).includes(text)
            : null;
        let broken = await judgeLeft(page, { project, warned, answer }, quiet);
        const shownThere = await shows();
        // Whatever is on screen now, the result belongs to Alpha: go and look.
        if (project !== ALPHA) {
          broken.push(...(await visitConnect(page, project, quiet)));
          await switchTo(page, ALPHA);
          await expect(switcher).toHaveAttribute(
            "aria-label",
            /Alpha project$/,
          );
          await quiet();
          await nav(page, "Playground");
          await expect(composer).toBeVisible();
          await quiet();
          // The draft was already judged where the interruption left it.
          broken.push(
            ...(await violations(page, {
              project: ALPHA,
              warned: true,
              answer,
            })),
          );
        }
        const shown = await shows();
        broken.push(...(await visitConnect(page, ALPHA, quiet)));
        const connected = await serverSwitch(page).isChecked();
        if (step === "connect" && !connected)
          broken.push("connection: Alpha's server did not stay connected");
        broken = [...new Set(broken)];
        // What the real server answered, as the page received it. Setup
        // actions must succeed; the interrupted one is pinned per cell.
        let reply: string | null = null;
        const exchanges = await answers();
        for (const { request, ...got } of exchanges) {
          journal.exchange("app", request, got);
          if (!url?.test(request.split(" ")[1])) {
            expect(failure(got), request).toBeNull();
            continue;
          }
          if (got.status === 0) reply = "none";
          else if (got.reply === ABORTED) reply = "aborted";
          else reply = failure(got) ? `failed ${got.status}` : "ok";
          if (
            reply.startsWith("failed") ||
            (interruption === "double" && reply !== "ok")
          )
            broken.push(`failed: the ${step} was answered ${reply}`);
        }
        const outcome: Outcome = {
          project: project.slug,
          shownThere,
          connected,
          reply,
          answer: shown,
          stored: keptTurns(standIn.stored, text),
          // The whole line: a second fault of a known kind must still show.
          broken: [...broken].sort(),
        };
        console.log(cell, JSON.stringify(outcome), broken.join("; "));
        expect(exchanges.length, "actions the page sent").toBeGreaterThan(0);
        if (actions) expect(actions.sent(), "one send per action").toBe(1);
        expect(problems).toEqual([]);
        expect(standIn.unexpected).toEqual([]);
        expect(app.blocked()).toEqual([]);

        if (recording) {
          expect(journal.problems).toEqual([]);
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
        // An altered reply can break the cell before `finish` is reached.
        for (const problem of journal.problems) console.log(cell, problem);
        app.stop();
      }
    });
  }
}
