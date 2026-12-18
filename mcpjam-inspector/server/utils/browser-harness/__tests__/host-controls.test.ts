import { describe, expect, it, vi } from "vitest";
import type { ScriptedStep } from "@/shared/scripted-steps";
import type { HarnessPresentation } from "../../../../shared/unattended-workspace";
import { entryControls, readAppControls } from "../app-controls";
import { listWorkspaceEntries, workspaceEntryFor, type WorkspaceEntry } from "../host-controls";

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
