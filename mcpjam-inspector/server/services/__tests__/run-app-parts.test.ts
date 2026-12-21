/**
 * The client page's App parts in a run, against the client-parts fixture:
 * what the run discovers for each server, and what the server receives when
 * the person uses a quick action, settings or @-mention search.
 */
import { MCPClientManager } from "@mcpjam/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startClientPartsServer } from "../../../test-servers/client-parts/server";
import { readRunAppCatalog } from "../run-app-catalog";
import { createRunAppParts } from "../run-app-parts";

const HOST = { hostStyle: "chatgpt" };
const SERVERS = [{ id: "parts", name: "Client parts fixture" }];

const cleanups: Array<() => Promise<void>> = [];
let manager: MCPClientManager;

beforeEach(async () => {
  const server = await startClientPartsServer();
  cleanups.push(() => server.close());
  manager = new MCPClientManager();
  cleanups.push(() => manager.disconnectAllServers());
  await manager.connectToServer("parts", { url: server.url, timeout: 5_000 });
});

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** What the fixture recorded for one client part. */
async function received(part: string) {
  const result = await manager.executeTool("parts", "list_received", { part });
  return (result as { structuredContent: { records: Record<string, unknown>[] } }).structuredContent.records;
}

async function makeParts() {
  const catalog = await readRunAppCatalog(manager, SERVERS, HOST, undefined, true);
  const shown = vi.fn(async () => {});
  const show = vi.fn(() => shown);
  const parts = createRunAppParts({
    manager, host: HOST, catalog: () => catalog, show,
    call: (serverId, name, args) => manager.executeTool(serverId, name, args),
  });
  return { catalog: catalog!, parts, show, shown };
}

describe("the run's App catalog on the client page", () => {
  it("lists each App's quick action, settings and mention search, and only on the client page", async () => {
    const { catalog } = await makeParts();
    expect(catalog.deepLinks).toBe("chatgpt");
    expect(catalog.servers).toEqual([expect.objectContaining({
      serverId: "parts",
      settings: {},
      mentions: { toolName: "search_mentions" },
      entries: expect.arrayContaining([
        expect.objectContaining({ kind: "global", toolName: "open_board" }),
        expect.objectContaining({ kind: "quick-action", toolName: "open_board", title: "Add card" }),
      ]),
    })]);
    const today = await readRunAppCatalog(manager, SERVERS, HOST);
    expect(today?.deepLinks).toBeUndefined();
    expect(today?.servers[0]).not.toHaveProperty("settings");
    expect(today?.servers[0]).not.toHaveProperty("mentions");
  });
});

describe("the run's App parts", () => {
  it("runs a quick action's tool with the arguments it declares", async () => {
    const { parts, show, shown } = await makeParts();
    await parts.run({ kind: "quick-action", serverId: "parts", toolName: "open_board" });
    expect(await received("quick-action")).toEqual([expect.objectContaining({ title: "Quick card" })]);
    expect(show).toHaveBeenCalledWith("parts", "add_card");
    expect(shown).toHaveBeenCalledWith({ title: "Quick card" }, expect.objectContaining({ structuredContent: { added: "Quick card" } }));

    // A page that can't open another App refuses before the server is called.
    show.mockImplementationOnce(() => {
      throw new Error("Close an App before opening another one.");
    });
    await expect(parts.run({ kind: "quick-action", serverId: "parts", toolName: "open_board" })).rejects.toThrow("Close an App");
    expect(await received("quick-action")).toHaveLength(1);
  });

  it("opens settings in the App's place, saves a value the server keeps, and gives way to the App", async () => {
    const { catalog, parts } = await makeParts();
    const app = { id: "call-1", serverId: "parts", title: "Client parts board", active: true };
    await parts.run({ kind: "settings", serverId: "parts" });
    expect(catalog.servers[0]!.settings?.document).toMatchObject({ values: { density: "comfortable" } });
    expect(parts.tabs([app])).toEqual([
      { ...app, active: false },
      { id: "settings:parts", serverId: "parts", title: "Client parts fixture settings", active: true, kind: "settings" },
    ]);

    await parts.run({ kind: "settings", serverId: "parts", set: { density: "compact" } });
    expect(catalog.servers[0]!.settings?.document).toMatchObject({ values: { density: "compact" } });
    const saved = await manager.executeTool("parts", "read_settings", {});
    expect(saved).toMatchObject({ structuredContent: { values: { density: "compact" } } });
    // A value the settings' schema refuses never reaches the server.
    await expect(parts.run({ kind: "settings", serverId: "parts", set: { density: "cozy" } })).rejects.toThrow();

    expect(parts.hide()).toBe(true);
    expect(parts.tabs([app]).map(({ active }) => active)).toEqual([true, false]);
    expect(parts.select("settings:parts")).toBe(true);
    expect(parts.close("settings:parts")).toBe(true);
    expect(parts.tabs([app])).toEqual([app]);
    expect(parts.close("settings:parts")).toBe(false);
  });

  it("searches a server's mentions and keeps what it found", async () => {
    const { catalog, parts } = await makeParts();
    await parts.run({ kind: "mention", serverId: "parts", query: "kick" });
    expect(await received("mention-search")).toEqual([expect.objectContaining({ query: "kick" })]);
    expect(catalog.servers[0]!.mentions?.found).toEqual({
      query: "kick",
      items: [expect.objectContaining({ resourceUri: "notes://client-parts/kickoff", title: "Kickoff notes" })],
    });
  });
});
