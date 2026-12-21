/**
 * The run page on the client page with the client-parts fixture, in real
 * Chromium: the persona or a script opens an App's settings and changes a
 * value (plan V4), runs its quick action and @-mentions its resource (V5),
 * each confirmed by what the server received, and the model under test can
 * use none of them (V2).
 */
import { MCPClientManager } from "@mcpjam/sdk";
import type { Locator, Page } from "playwright";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startClientPartsServer } from "../../../../test-servers/client-parts/server";
import { PLAYGROUND_TOOL_NAMES, PRODUCT_CHROME_NAMES } from "../../../../shared/playground-tool-names";
import {
  createBrowserSessionContext,
  type BrowserSessionContext,
} from "../../../services/browser-session-context";
import { isChromiumInstalled, McpAppBrowserHarness } from "../../mcp-app-browser-harness";
import { appDocument } from "../app-frames";

const HAS_CHROMIUM = await isChromiumInstalled();

const cleanups: Array<() => Promise<void>> = [];
let manager: MCPClientManager;
let modelPage: McpAppBrowserHarness | undefined;

beforeEach(async () => {
  const server = await startClientPartsServer();
  cleanups.push(() => server.close());
  manager = new MCPClientManager();
  cleanups.push(() => manager.disconnectAllServers());
  await manager.connectToServer("parts", { url: server.url, timeout: 5_000 });
  // The model's page is the harness that draws the client page.
  const show = McpAppBrowserHarness.prototype.showWorkspace;
  const spy = vi.spyOn(McpAppBrowserHarness.prototype, "showWorkspace")
    .mockImplementation(function (this: McpAppBrowserHarness, controlsOnly) {
      modelPage = this;
      return show.call(this, controlsOnly);
    });
  cleanups.push(async () => spy.mockRestore());
});

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  modelPage = undefined;
});

/** What the fixture recorded for one client part. */
async function received(part: string) {
  const result = await manager.executeTool("parts", "list_received", { part });
  return (result as { structuredContent: { records: unknown[] } }).structuredContent.records;
}

async function density() {
  const result = await manager.executeTool("parts", "read_settings", {});
  return (result as { structuredContent: { values: { density: string } } }).structuredContent.values.density;
}

async function startRun(
  calls: Pick<Parameters<typeof createBrowserSessionContext>[0], "callWidgetTool" | "callPersonTool"> = {},
): Promise<{ ctx: BrowserSessionContext; page: Page }> {
  const ctx = await createBrowserSessionContext({
    mcpClientManager: manager,
    logScope: "sessionSimulation",
    clientPage: true,
    getWorkspacePresentation: () => ({ messages: [{ role: "user", text: "Show me the board" }] }),
    ...calls,
  });
  cleanups.push(() => ctx.dispose());
  await ctx.startWorkspace({
    host: { hostStyle: "chatgpt" },
    servers: [{ id: "parts", name: "Client parts fixture" }],
    discoverApps: true,
  });
  return { ctx, page: modelPage!["page"]! };
}

async function persona(ctx: BrowserSessionContext, name: string) {
  const control = (await ctx.listPersonaAppControls()).find((each) => each.name === name);
  expect(control, name).toBeDefined();
  return ctx.clickPersonaAppControl(control!);
}

async function center(locator: Locator): Promise<[number, number]> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("The control is not showing.");
  return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)];
}

describe.skipIf(!HAS_CHROMIUM)("the client page's App parts in a run", () => {
  it("lets the persona change an App's settings, run its quick action and @-mention its resource", async () => {
    const { ctx, page } = await startRun();
    expect((await ctx.listPersonaAppControls()).map(({ role, name }) => `${role}: ${name}`)).toEqual([
      "button: Client parts board",
      "button: Add card",
      "menuitem: Client parts panel",
      "menuitem: Settings",
      "option: Client parts fixture",
    ]);

    // V4: settings open in the side panel, and the persona's choice is saved.
    expect(await persona(ctx, "Settings")).toMatchObject({ ok: true });
    const settings = page.getByRole("region", { name: "Client parts fixture settings" });
    await expect.poll(() => settings.getByText("Card density").count()).toBe(1);
    expect(await persona(ctx, "Card density: compact")).toMatchObject({ ok: true });
    expect(await density()).toBe("compact");
    await expect.poll(() => settings.getByRole("combobox").textContent()).toBe("compact");
    // The settings are the client's, with none of the Playground's tools beside them.
    for (const { role, name } of [...Object.values(PLAYGROUND_TOOL_NAMES).flat(), ...PRODUCT_CHROME_NAMES]) {
      const found = role ? page.getByRole(role, { name, exact: typeof name === "string" }) : page.getByText(name, { exact: true });
      expect(await found.count(), `${role ?? "text"} ${String(name)}`).toBe(0);
    }

    expect(await persona(ctx, "Add card")).toMatchObject({ ok: true });
    expect(await received("quick-action")).toEqual([expect.objectContaining({ title: "Quick card" })]);

    // V5, through a script's host step: the composer's @-mention search reaches the server.
    expect(await ctx.replayInteractStep("open_board", {
      kind: "click", target: { scope: "host", role: { role: "option", name: "Client parts fixture", exact: true } },
    })).toMatchObject({ ok: true });
    expect(await received("mention-search")).toEqual([expect.objectContaining({ query: "" })]);
  }, 90_000);

  it("opens an App and saves settings for a persona whose client gates its Apps' calls on approval", async () => {
    const { ctx } = await startRun({
      // The gate a client that requires tool approval puts on an App's own calls, with no one to approve.
      callWidgetTool: async () => {
        throw new Error("This call needs an approval no one can give.");
      },
      callPersonTool: (serverId, name, args) => manager.executeTool(serverId, name, args),
    });
    // The person's own clicks don't wait on that gate.
    expect(await persona(ctx, "Client parts board")).toMatchObject({ ok: true });
    expect(modelPage!.getMountedWidgetId()).toBeDefined();
    expect(await persona(ctx, "Settings")).toMatchObject({ ok: true });
    expect(await persona(ctx, "Card density: compact")).toMatchObject({ ok: true });
    expect(await density()).toBe("compact");
  }, 90_000);

  it("takes the page's own settings form and quick action button through the session", async () => {
    const { page } = await startRun();
    await page.getByRole("button", { name: "Add card" }).click();
    await expect.poll(() => received("quick-action")).toHaveLength(1);

    await page.getByRole("button", { name: "Client parts board options" }).click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    const settings = page.getByRole("region", { name: "Client parts fixture settings" });
    await settings.getByRole("combobox").click();
    await page.getByRole("option", { name: "compact" }).click();
    await settings.getByRole("button", { name: "Save settings" }).click();
    await expect.poll(density).toBe("compact");
  }, 90_000);

  it("keeps the model under test from every new control: each click is refused and reaches no server", async () => {
    const { ctx, page } = await startRun();
    expect(await persona(ctx, "Client parts board")).toMatchObject({ ok: true });
    const app = modelPage!.getMountedWidgetId()!;
    // Settings open beside the App, as a tab the model could aim at.
    expect(await persona(ctx, "Settings")).toMatchObject({ ok: true });
    // In the App's place, they offer their choices and the way back to the App.
    expect((await ctx.listPersonaAppControls()).map(({ name }) => name)).toEqual(
      expect.arrayContaining(["Client parts board", "Card density: compact"]),
    );
    const before = { cards: await received("quick-action"), searches: await received("mention-search") };

    const targets = [
      page.getByRole("button", { name: "Add card" }),
      page.getByRole("button", { name: "Client parts board options" }),
      page.getByRole("tab", { name: "Client parts fixture settings" }),
      page.locator("[data-client-part='composer'] textarea"),
    ];
    for (const target of targets) {
      // The model's action shows its App first, so settings give way.
      const result = await modelPage!.executeAction({ toolCallId: app, action: { action: "left_click", coordinate: await center(target) } });
      expect(result).toMatchObject({ note: "outside_app", widgetToolCalls: [] });
    }
    expect(await modelPage!.executeAction({ toolCallId: app, action: { action: "type", text: "@Client" } }))
      .toMatchObject({ note: "outside_app" });
    expect(await page.getByRole("menuitem", { name: "Settings" }).count()).toBe(0);
    expect(await page.getByRole("listbox", { name: "Plugins" }).count()).toBe(0);
    expect({ cards: await received("quick-action"), searches: await received("mention-search"), density: await density() })
      .toEqual({ ...before, density: "comfortable" });

    // Its own App, shown in the settings' place, still takes its click.
    const press = (await appDocument(page, app)).getByRole("button", { name: "Press the board button" });
    expect(await modelPage!.executeAction({ toolCallId: app, action: { action: "left_click", coordinate: await center(press) } }))
      .toMatchObject({ widgetToolCalls: [expect.objectContaining({ name: "record_app_click" })] });
    expect(await received("app-click")).toEqual([expect.objectContaining({ app: "board" })]);
  }, 90_000);
});
