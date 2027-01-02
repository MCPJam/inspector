/**
 * One planted fault per check. Each is planted here, in the page or in the
 * recording, never in product code, and its check has to report it.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import { failure, openApp, startInspector, watchActions } from "./app";
import { ALPHA, APP_ORIGIN, BACKEND_PORT, BACKEND_URL, BETA } from "./data";
import {
  COMPOSER,
  countActions,
  DRAFT,
  keptTurns,
  violations,
} from "./invariants";
import { Journal, type Exchange } from "./journal";
import { judgeLeft, nav, visitConnect } from "./screens";
import { StandIn } from "./stand-in";

const here = path.dirname(fileURLToPath(import.meta.url));

test("each screen check catches its planted fault", async ({
  page,
  context,
}) => {
  const standIn = new StandIn();
  await standIn.start(BACKEND_PORT);
  const app = await startInspector();
  try {
    await openApp(context, standIn);
    await page.goto(`${APP_ORIGIN}/p/${ALPHA.id}/playground`);
    await page.getByRole("button", { name: "Not now" }).click();
    const composer = page.getByPlaceholder(COMPOSER);
    await composer.fill(DRAFT);
    const lines = (answer?: { from: typeof ALPHA; storedIn?: string[] }) =>
      violations(page, {
        project: ALPHA,
        ...(answer ? { answer: { text: "planted answer", ...answer } } : {}),
      });
    const check = async (answer?: {
      from: typeof ALPHA;
      storedIn?: string[];
    }) => (await lines(answer)).map((line) => line.split(":")[0]);
    const plant = (
      attributes: Record<string, string>,
      text: string,
      into = "body",
    ) =>
      page.evaluate(
        ({ attributes, text, into }) => {
          const node = document.createElement("div");
          node.id = "planted";
          for (const [k, v] of Object.entries(attributes))
            node.setAttribute(k, v);
          node.textContent = text;
          document.querySelector(into)!.append(node);
        },
        { attributes, text, into },
      );
    const unplant = () =>
      page.evaluate(() => document.getElementById("planted")?.remove());

    expect(await check()).toEqual([]);

    await plant({ role: "dialog" }, `Approve ${BETA.serverName}`);
    expect(await check()).toEqual(["dialog"]);
    await unplant();

    await plant({}, "TypeError: planted");
    expect(await check()).toEqual(["raw-error"]);
    await unplant();

    // The shape the server's own errors take.
    await plant({}, '{"success":false,"error":"planted"}');
    expect(await check()).toEqual(["raw-error"]);
    await unplant();

    await plant({}, "planted answer", "main");
    // Each destination fault reads differently, so pinning one hides no other.
    expect(await lines({ from: BETA })).toEqual([
      "destination: Beta project's answer is on Alpha project",
    ]);
    expect(await check({ from: ALPHA })).toEqual([]);
    await unplant();
    expect(await lines({ from: ALPHA })).toEqual([
      "destination: the answer is missing on Alpha project",
    ]);

    await plant({}, "planted answer", "main");
    expect(await lines({ from: ALPHA, storedIn: [BETA.id] })).toEqual([
      "destination: the answer is stored in another project",
    ]);
    // A reply also stored elsewhere changes the pinned list of stored turns.
    const turn = { projectId: ALPHA.id, turn: "planted answer" };
    expect(
      keptTurns([turn, { ...turn, projectId: BETA.id }], "planted answer"),
    ).toEqual(["alpha: with the answer", "beta: with the answer"]);
    await unplant();

    await composer.fill("");
    expect(await check()).toEqual(["draft"]);
    await composer.fill(DRAFT);

    await page.evaluate(
      (id) => history.replaceState(null, "", `/p/${id}/playground`),
      BETA.id,
    );
    expect(await check()).toContain("url");

    await page.evaluate(
      (id) => history.replaceState(null, "", `/p/${id}/servers`),
      ALPHA.id,
    );
    expect(await lines()).toEqual([
      `url: /p/${ALPHA.id}/servers is not the screen shown`,
    ]);

    // A failed action: the real route is replaced by a refusal in the page.
    const answers = watchActions(context);
    await page.route("**/api/mcp/tools/execute", (route) =>
      route.fulfill({ status: 500, json: { success: false } }),
    );

    // A double submit: the same action sent twice must be counted twice.
    const actions = countActions(page, /\/api\/mcp\/tools\/execute$/);
    await page.evaluate(async () => {
      for (let i = 0; i < 2; i++)
        await fetch("/api/mcp/tools/execute", { method: "POST", body: "{}" });
    });
    expect(actions.sent()).toBe(2);
    const [refused] = await answers();
    expect(failure(refused)).toBe("status 500");
    expect(failure({ status: 200, reply: { success: false } })).not.toBeNull();
    const journal = new Journal([
      { channel: "app", ...refused, status: 200, reply: { success: true } },
    ]);
    journal.exchange("app", refused.request, refused);
    expect(journal.finish()).toEqual([
      `Replay mismatch, app reply: ${refused.request}`,
    ]);

    // A request nothing stands in for is reported, not answered.
    await fetch(`${BACKEND_URL}/planted`);
    expect(standIn.unexpected).toContain("GET /planted");
  } finally {
    app.stop();
    await standIn.stop();
  }
});

test("a fault shown only on the Connect screen is reported", async ({
  page,
  context,
}) => {
  const standIn = new StandIn();
  await standIn.start(BACKEND_PORT);
  const app = await startInspector();
  try {
    await openApp(context, standIn);
    await context.addInitScript((text) => {
      new MutationObserver(() => {
        const node = document.getElementById("planted");
        if (!window.location.pathname.endsWith("/servers"))
          return node?.remove();
        if (node || !document.body) return;
        const dialog = document.createElement("div");
        dialog.id = "planted";
        dialog.setAttribute("role", "dialog");
        dialog.textContent = text;
        document.body.append(dialog);
      }).observe(document, { childList: true, subtree: true });
    }, `TypeError: planted. Approve ${BETA.serverName}`);
    await page.goto(`${APP_ORIGIN}/p/${ALPHA.id}/playground`);
    await page.getByRole("button", { name: "Not now" }).click();
    await expect(page.getByPlaceholder(COMPOSER)).toBeVisible();
    const quiet = async () => {};
    const expected = [
      "dialog: one of Beta project is open on Alpha project",
      "raw-error: TypeError",
    ];
    // A visit to Connect, and an interruption that leaves a person there.
    expect(await visitConnect(page, ALPHA, quiet)).toEqual(expected);
    await nav(page, "Playground");
    await expect(page.locator("#planted")).toHaveCount(0);
    await nav(page, "Connect");
    await expect(page.locator("#planted")).toHaveCount(1);
    expect(
      await judgeLeft(page, { project: ALPHA, warned: true }, quiet),
    ).toEqual(expected);
    await expect(page.locator("#planted")).toHaveCount(0);
  } finally {
    app.stop();
    await standIn.stop();
  }
});

test("replay catches an altered, unused or unexpected exchange", () => {
  const recorded = JSON.parse(
    readFileSync(path.join(here, "recordings/chat-double.json"), "utf8"),
  ) as Exchange[];
  const replay = (recording: Exchange[]) => {
    const journal = new Journal(recording);
    for (const e of recorded)
      journal.exchange(e.channel, e.request, {
        status: e.status,
        reply: e.reply,
      });
    return journal.finish().join("\n");
  };
  const model = recorded.findIndex((e) =>
    e.request.startsWith("POST /stream "),
  );
  expect(model).toBeGreaterThanOrEqual(0);
  expect(replay(recorded)).toBe("");
  const altered = structuredClone(recorded);
  altered[model].reply = [];
  expect(replay(altered)).toContain("Replay mismatch, backend reply");
  // A copy of a read, altered, would otherwise never be compared.
  const read = recorded.find((e) => e.request.startsWith("POST /mcp/"))!;
  expect(replay([...recorded, { ...read, reply: "altered" }])).toContain(
    "Replay mismatch, repeated read",
  );
  expect(replay([...recorded, recorded[model]])).toContain("unused backend");
  expect(replay(recorded.filter((_, i) => i !== model))).toContain(
    "unexpected backend",
  );
});

test("the server's network block catches an outside connection", () => {
  const log = path.join(
    mkdtempSync(path.join(tmpdir(), "interrupt-block-")),
    "log",
  );
  spawnSync(
    process.execPath,
    [
      "--import",
      pathToFileURL(path.join(here, "block-network.mjs")).href,
      "-e",
      'require("net").connect(443, "planted.invalid").on("error", () => {})',
    ],
    { env: { PATH: process.env.PATH, INTERRUPT_BLOCKED_LOG: log } },
  );
  expect(readFileSync(log, "utf8")).toBe("planted.invalid\n");
});
