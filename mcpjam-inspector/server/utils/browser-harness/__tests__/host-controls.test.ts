import { describe, expect, it, vi } from "vitest";
import type { ScriptedStep } from "@/shared/scripted-steps";
import type { HarnessPresentation } from "../../../../shared/unattended-workspace";
import { entryControls, readAppControls } from "../app-controls";
import { listWorkspaceEntries, openWorkspaceEntry, recordedAppPanelControl, workspaceEntryFor, type WorkspaceEntry } from "../host-controls";

const presentation = (entries: NonNullable<HarnessPresentation["appCatalog"]>["servers"]): HarnessPresentation => ({
  sharedWorkspace: { id: "workspace" },
  appCatalog: { servers: entries },
});

describe("listWorkspaceEntries", () => {
  it("lists the openable sidebar and side panel entries, each by a name only it has", () => {
    const entries = listWorkspaceEntries(presentation([
      {
        serverId: "parts", name: "Parts", entries: [
          { kind: "global", toolName: "library", title: "Parts library" },
          { kind: "thread", toolName: "details", title: "Part details" },
          { kind: "quick-action", toolName: "new_part", title: "New part" },
          { kind: "global", toolName: "broken", title: "Broken", unopenable: ["needs an argument"] },
          { kind: "global", toolName: "search", title: "Search" },
          { kind: "global", toolName: "show", title: "Show app" },
        ],
      },
      {
        serverId: "orders", name: "Orders", entries: [
          { kind: "global", toolName: "search", title: "Search" },
          { kind: "thread", toolName: "library", title: "Parts library" },
        ],
      },
    ]));
    expect(entries).toEqual([
      { role: "button", name: "Parts library", intent: { kind: "open-app", entrypoint: "global", serverId: "parts", toolName: "library" } },
      { role: "menuitem", name: "Part details", intent: { kind: "open-app", entrypoint: "thread", serverId: "parts", toolName: "details" } },
      { role: "menuitem", name: "Parts library", intent: { kind: "open-app", entrypoint: "thread", serverId: "orders", toolName: "library" } },
    ]);
    expect(listWorkspaceEntries(undefined)).toEqual([]);
  });

  it("lists the page's own controls first, and leaves out a name an App entry shares", () => {
    const request = { ownerId: "parts", requestId: "call-3" };
    const controls: WorkspaceEntry[] = [
      { role: "button", name: "Connect", intent: { kind: "sign-in", request, action: "open" } },
      { role: "button", name: "Not now", intent: { kind: "sign-in", request, action: "dismiss" } },
    ];
    const entries = listWorkspaceEntries(presentation([
      {
        serverId: "parts", name: "Parts", entries: [
          { kind: "global", toolName: "library", title: "Parts library" },
          { kind: "global", toolName: "later", title: "Not now" },
        ],
      },
    ]), { controls });
    expect(entries).toEqual([
      controls[0],
      { role: "button", name: "Parts library", intent: { kind: "open-app", entrypoint: "global", serverId: "parts", toolName: "library" } },
    ]);
  });

  it("adds the client page's App parts, and its reply links, only on the client page", () => {
    const parts = presentation([{
        serverId: "parts", name: "Client parts", entries: [
          { kind: "global", toolName: "board", title: "Board" },
          { kind: "quick-action", toolName: "board", title: "Add card" },
        ],
        settings: {
          document: {
            schema: {
              type: "object",
              properties: {
                density: { type: "string", title: "Card density", enum: ["comfortable", "compact"] },
                sound: { type: "boolean", title: "Sound" },
                label: { type: "string", title: "Label" },
              },
            },
            values: { density: "comfortable", sound: true, label: "Mine" },
          },
        },
        mentions: { toolName: "search_mentions" },
      }]);
    const shown: HarnessPresentation = {
      ...parts,
      appCatalog: { ...parts.appCatalog!, deepLinks: "chatgpt" },
      messages: [
        { role: "user", text: "Open chatgpt://plugins/server-parts/app/board" },
        {
          role: "assistant",
          text: "Open [the board](chatgpt://plugins/server-parts/app/board), or chatgpt://plugins/server-parts/app/board or [docs](https://example.com) or [Board](chatgpt://plugins/x/app/board).",
        },
      ],
    };
    const board = { kind: "open-app", serverId: "parts", toolName: "board", entrypoint: "global" };
    const save = (set: Record<string, string | boolean>) => ({ kind: "settings", serverId: "parts", set });
    expect(listWorkspaceEntries(shown, { controls: [] })).toEqual([
      { role: "button", name: "Board", intent: board },
      { role: "button", name: "Add card", intent: { kind: "quick-action", serverId: "parts", toolName: "board" } },
      { role: "menuitem", name: "Settings", intent: { kind: "settings", serverId: "parts" } },
      { role: "option", name: "Card density: compact", intent: save({ density: "compact" }) },
      { role: "switch", name: "Sound", intent: save({ sound: false }) },
      { role: "option", name: "Client parts", intent: { kind: "mention", serverId: "parts", query: "" } },
      { role: "button", name: "the board", intent: board },
      { role: "button", name: "chatgpt://plugins/server-parts/app/board", intent: board },
    ]);
    expect(listWorkspaceEntries(shown)).toEqual([{ role: "button", name: "Board", intent: board }]);
    // A client that opens no plugin links, or another runtime's, offers none.
    expect(listWorkspaceEntries({ ...shown, appCatalog: parts.appCatalog }, { controls: [] }).map(({ name }) => name))
      .not.toContain("the board");
    expect(listWorkspaceEntries({ ...shown, appCatalog: { ...parts.appCatalog!, deepLinks: "codex" } }, { controls: [] })
      .map(({ name }) => name)).not.toContain("the board");
  });
});

describe("workspaceEntryFor", () => {
  const entries: WorkspaceEntry[] = [
    { role: "button", name: "Parts library", intent: { kind: "open-app", entrypoint: "global", serverId: "parts", toolName: "library" } },
  ];
  const click = (target: Extract<ScriptedStep, { kind: "click" }>["target"], clickType?: "left" | "double"): ScriptedStep =>
    ({ kind: "click", target, ...(clickType ? { clickType } : {}) });
  const role = { role: "button", name: "Parts library", exact: true };

  it("matches a host left click on an entry's exact role and name", () => {
    expect(workspaceEntryFor(entries, click({ scope: "host", role }))).toBe(entries[0]);
    expect(workspaceEntryFor(entries, click({ scope: "host", role }, "left"))).toBe(entries[0]);
  });

  it("matches nothing else", () => {
    for (const step of [
      click({ role }),
      click({ scope: "host", role }, "double"),
      click({ scope: "host", role: { ...role, exact: false } }),
      click({ scope: "host", role: { ...role, role: "menuitem" } }),
      click({ scope: "host", role, nth: 0 }),
      click({ scope: "host", role, css: "button" }),
      click({ scope: "host", text: "Parts library" }),
      { kind: "type", target: { scope: "host", role }, text: "x" } satisfies ScriptedStep,
    ]) {
      expect(workspaceEntryFor(entries, step)).toBeUndefined();
    }
  });
});

describe("recordedAppPanelControl", () => {
  const click = (target: Extract<ScriptedStep, { kind: "click" }>["target"], clickType?: "left" | "double"): ScriptedStep =>
    ({ kind: "click", target, ...(clickType ? { clickType } : {}) });
  const button = (name: string) => ({ role: "button", name, exact: true });

  it("names today's App panel control a recorded host click targets", () => {
    expect(recordedAppPanelControl(click({ scope: "host", role: button("Back to chat") }))).toBe("Back to chat");
    expect(recordedAppPanelControl(click({ scope: "host", role: button("Show app") }, "left"))).toBe("Show app");
  });

  it("names none for any other click, such as an App's own button or a sidebar entry", () => {
    for (const step of [
      click({ role: button("Back to chat") }),
      click({ scope: "host", role: button("Parts library") }),
      click({ scope: "host", role: button("Show app") }, "double"),
      click({ scope: "host", role: { ...button("Show app"), exact: false } }),
      click({ scope: "host", role: { ...button("Show app"), role: "menuitem" } }),
      click({ scope: "host", role: button("Show app"), nth: 0 }),
      click({ scope: "host", text: "Show app" }),
    ]) {
      expect(recordedAppPanelControl(step)).toBeUndefined();
    }
  });
});

describe("readAppControls with the run page's entries", () => {
  const named = (count: number) => Array.from({ length: count }, (_, i) => ({ role: { role: "button", name: `Seat ${i}` } }));
  const harness = (host: string | undefined, entries: number) => ({
    visibleHostAppControl: vi.fn(async () => host),
    captureSnapshot: vi.fn(async () => ({ mode: "a11y" as const, tree: "", elements: named(30), capturedAt: 0 })),
    workspaceEntries: () => Array.from({ length: entries }, (_, i): WorkspaceEntry => ({
      role: "button", name: `App ${i}`,
      intent: { kind: "open-app", entrypoint: "global", serverId: "parts", toolName: `app_${i}` },
    })),
  });

  it("keeps the whole list within 20, entries last and at most 8 of them", async () => {
    const controls = await readAppControls(harness("Back to chat", 10), "tc-1");
    expect(controls).toHaveLength(20);
    expect(controls.slice(11, 12)).toEqual([{ toolCallId: "tc-1", role: "button", name: "Back to chat", scope: "host" }]);
    expect(controls.slice(12).map(({ name, scope }) => [name, scope])).toEqual(
      Array.from({ length: 8 }, (_, i) => [`App ${i}`, "host"]));
  });

  it("lists the entries beside a hidden App's Show app, and alone with no App", async () => {
    expect((await readAppControls(harness("Show app", 2), "tc-1")).map(({ name }) => name))
      .toEqual(["Show app", "App 0", "App 1"]);
    expect(entryControls(harness(undefined, 1), "workspace")).toEqual([
      { toolCallId: "workspace", role: "button", name: "App 0", scope: "host" },
    ]);
  });
});

describe("openWorkspaceEntry", () => {
  const step: ScriptedStep = { kind: "click", target: { scope: "host", role: { role: "button", name: "Parts library", exact: true } } };
  const entry: WorkspaceEntry = {
    role: "button", name: "Parts library", intent: { kind: "open-app", serverId: "parts", toolName: "library", entrypoint: "global" },
  };

  it("refuses with no screenshot left, and opens nothing", async () => {
    const open = vi.fn(async () => {});
    expect(await openWorkspaceEntry(step, entry, { screenshotsLeft: () => false, open, screenshot: async () => "png" }))
      .toMatchObject({ ok: false, note: "screenshot_budget_exceeded" });
    expect(open).not.toHaveBeenCalled();
  });

  it("keeps an open whose App's render took the last screenshot, and takes no step screenshot", async () => {
    let left = 1;
    const screenshot = vi.fn(async () => "png");
    const result = await openWorkspaceEntry(step, entry, {
      screenshotsLeft: () => left > 0,
      // The App's render captures its own screenshot.
      open: async () => { left -= 1; },
      screenshot,
    });
    expect(result).toMatchObject({ ok: true });
    expect(result.screenshotBase64).toBeUndefined();
    expect(screenshot).not.toHaveBeenCalled();
  });
});
