import { expect, test, type Route } from "@playwright/test";
import { PROJECT_ID } from "../visual/app-data";
import { prepareApp } from "../visual/app-network";
import { server, weatherTool } from "../visual/product-data";
import { serveLiveConvex, type Answer } from "./convex";
import { HOSTED, LOCAL, localPlaygroundFixture, playgroundFixture } from "./fixture";
import { firstOf, held, judge } from "./verdict";

const playground = `/p/${PROJECT_ID}/playground`;
const OTHER_PROJECT = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

test("PH-04 a disconnect that fails late stays in the project it started in", async ({ page, context }) => {
  const tools = page.getByRole("button", { name: "Servers Weather" });
  const disconnect = held<void>();
  let disconnects = 0;
  await judge(
    page,
    async () => {
      const base = localPlaygroundFixture();
      const other = { ...server, _id: "ffffffffffffffffffffffffffffffff", projectId: OTHER_PROJECT };
      const [project] = base.queries["projects:getMyProjects"] as object[];
      const queries: Record<string, Answer> = {
        ...base.queries,
        "projects:getMyProjects": [project, { ...project, _id: OTHER_PROJECT, name: "Travel Assistant" }],
        "servers:getProjectServers": ({ projectId }: { projectId?: string }) =>
          projectId === OTHER_PROJECT ? [other] : [server],
        "servers:listForProjects": { [PROJECT_ID]: [server], [OTHER_PROJECT]: [other] },
      };
      const fixture = { ...base, queries };
      const failures = await prepareApp(context, "light", fixture, LOCAL);
      await serveLiveConvex(context, fixture, failures);
      await page.route("**/api/mcp/servers/Weather", async (route) => {
        // The switch waits for the first disconnect. The cleanup that follows
        // it is the one still on its way when the next project connects.
        if (route.request().method() !== "DELETE") return route.fallback();
        if (disconnects++ === 0) return route.fulfill({ json: { success: true } });
        await disconnect.reply;
        await route.fulfill({ json: { success: false, error: "The server did not stop" } });
      });
      await page.goto(LOCAL + playground);
      await expect(tools).toBeVisible();
      // The switcher closes itself when the page behind it re-renders.
      await expect(async () => {
        await page.getByRole("button", { name: /^Switch context/ }).click();
        await page.getByText("Travel Assistant").click({ timeout: 1_500 });
      }).toPass();
      await expect(page.getByRole("button", { name: /^Switch context.*Travel Assistant/ })).toBeVisible();
      await expect.poll(() => disconnects).toBeGreaterThan(1);
      await page.getByRole("button", { name: "Playground", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${OTHER_PROJECT}/playground`));
      await expect(tools).toBeVisible();
    },
    async () => {
      disconnect.release();
      await page.waitForTimeout(1_500);
      return firstOf({
        symptom: async () => page.getByText("No server connected yet.").isVisible(),
        healthy: async () => tools.isVisible(),
      });
    },
  );
});

const NAMES = ["Weather", "Flights", "Hotels", "Trains", "Maps", "Currency", "Calendar"];

/** A hosted Playground with seven servers and live Events turned on. */
function manyServers() {
  const servers = NAMES.map((name, at) => ({
    ...server,
    _id: String(at).repeat(32),
    name,
    url: `https://${name.toLowerCase()}.visual.invalid/mcp`,
  }));
  const fixture = playgroundFixture(servers.map(({ _id }) => _id));
  const each = (entry: (name: string) => unknown) =>
    Object.fromEntries(servers.map(({ _id, name }) => [_id, entry(name)]));
  return {
    ...fixture,
    queries: {
      ...fixture.queries,
      "servers:getProjectServers": servers,
      "eventSubscriptions:access": { scope: "project" },
      "eventSubscriptions:list": [],
      "servers:listForProjects": { [PROJECT_ID]: servers },
    },
    responses: {
      ...fixture.responses,
      "/api/web/flags": { flags: { "mcp-events-enabled": true } },
      "/api/web/tools/list-multi": { results: each(() => ({ tools: [weatherTool] })) },
      "/api/web/prompts/list-multi": { results: each(() => ({ prompts: [] })) },
    },
  };
}
const catalog = { events: [], support: { declared: true, delivery: ["poll"] } };

test("PH-05 opening the Playground reads a few event catalogs at a time", async ({ page, context }) => {
  let open = 0;
  let most = 0;
  let read = 0;
  await judge(
    page,
    async () => {
      await prepareApp(context, "light", manyServers(), HOSTED);
      await page.route("**/api/web/events/list", async (route) => {
        most = Math.max(most, ++open);
        // Slow enough that reads started together are all open together.
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        open--;
        read++;
        await route.fulfill({ json: catalog });
      });
      await page.goto(HOSTED + playground);
      await expect.poll(() => read, { timeout: 25_000 }).toBeGreaterThanOrEqual(NAMES.length);
    },
    async () => {
      test.info().annotations.push({ type: "measured", description: `${most} catalogs read at once` });
      return most > 4 ? "symptom" : "healthy";
    },
  );
});

test("PH-06 a server that connects late leaves loaded event catalogs alone", async ({ page, context }) => {
  const reads: string[] = [];
  const late = held<void>();
  const lateServer = "6".repeat(32);
  const serverOf = (route: Route): string => route.request().postDataJSON().serverId;
  await judge(
    page,
    async () => {
      await prepareApp(context, "light", manyServers(), HOSTED);
      await page.route("**/api/web/servers/validate", async (route) => {
        if (serverOf(route) === lateServer) await late.reply;
        await route.fallback();
      });
      await page.route("**/api/web/events/list", async (route) => {
        reads.push(serverOf(route));
        await route.fulfill({ json: catalog });
      });
      await page.goto(HOSTED + playground);
      await expect
        .poll(() => new Set(reads).size, { timeout: 25_000 })
        .toBe(NAMES.length - 1);
      await page.waitForTimeout(1_500);
      expect(reads).not.toContain(lateServer);
    },
    async () => {
      const before = reads.length;
      late.release();
      await expect.poll(() => reads.includes(lateServer)).toBe(true);
      await page.waitForTimeout(1_500);
      const again = reads.slice(before).filter((id) => id !== lateServer);
      test.info().annotations.push({ type: "measured", description: `${again.length} loaded catalogs read again` });
      return again.length > 0 ? "symptom" : "healthy";
    },
  );
});

test("PH-09 removing a server spares the same-named one in another project", async ({ page, context }) => {
  const sibling = { ...server, _id: "ffffffffffffffffffffffffffffffff", projectId: OTHER_PROJECT };
  const base = playgroundFixture();
  // The workspace's list can name a sibling project's server first.
  const fixture = {
    ...base,
    queries: { ...base.queries, "servers:getProjectServers": [sibling, server] },
    mutations: { ...base.mutations, "servers:deleteServer": null },
  };
  let convex: Awaited<ReturnType<typeof serveLiveConvex>>;
  const removals = () => convex.calls.filter(({ path }) => path === "servers:deleteServer");
  await judge(
    page,
    async () => {
      const failures = await prepareApp(context, "light", fixture, HOSTED);
      convex = await serveLiveConvex(context, fixture, failures);
      await page.goto(HOSTED + playground);
      await expect(page.getByRole("button", { name: "Servers Weather" })).toBeVisible();
      await page.getByRole("button", { name: "Connect", exact: true }).click();
      await page.getByRole("button", { name: "Open actions menu for Weather" }).click();
      await page.getByRole("menuitem", { name: "Remove server" }).click();
      await expect.poll(() => removals().length).toBe(1);
    },
    async () => {
      const [{ args }] = removals();
      test.info().annotations.push({
        type: "measured",
        description: `removed ${args.serverId === server._id ? "this project's" : "another project's"} server`,
      });
      return args.serverId === server._id ? "healthy" : "symptom";
    },
  );
});
