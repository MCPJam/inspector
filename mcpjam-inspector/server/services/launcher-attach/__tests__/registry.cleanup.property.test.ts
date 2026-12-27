/**
 * Quitting a dev command removes the servers it added, and nothing removes one
 * it still uses. Drives the real registry with one stand-in browser tab that
 * saves and removes servers the way `use-launcher-attach.ts` does.
 */
import { expect, it } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import type { LauncherTask } from "../../../../shared/launcher-attach.js";
import { LauncherAttachRegistry } from "../registry.js";

const SERVER = { name: "billing", url: "http://localhost:3000/mcp" };

class Tab {
  project = "Acme";
  /** Projects that have the server the dev command added. */
  added = new Set<string>();
  /** Where each running dev command is connected. */
  connectedIn = new Map<string, string>();
  private todo: LauncherTask[] = [];

  constructor(private registry: LauncherAttachRegistry) {}

  /** Asks MCPJam for work. It is done later: a tab can be busy. */
  ask() {
    const { tasks } = this.registry.poll("tab", {
      focusedAt: 1,
      signedIn: true,
      project: { id: this.project, name: this.project },
    });
    const key = (task: LauncherTask) => `${task.kind} ${task.attachId}`;
    for (const task of tasks)
      if (!this.todo.some((known) => key(known) === key(task)))
        this.todo.push(task);
  }

  work() {
    for (const { kind, attachId, decision } of this.todo.splice(0)) {
      if (kind === "attach") this.add(attachId);
      else if (decision?.projectId === this.project) {
        if (decision.createdByAttach) this.added.delete(this.project);
        this.registry.released(attachId, "tab");
      }
    }
  }

  private add(attachId: string) {
    if (this.registry.claim(attachId, "tab")) return;
    const decision = {
      projectId: this.project,
      projectName: this.project,
      serverName: SERVER.name,
      createdByAttach: !this.added.has(this.project),
    };
    this.added.add(this.project);
    this.registry.result(attachId, {
      tabId: "tab",
      outcome: "connected",
      decision,
    });
    this.connectedIn.set(attachId, this.project);
  }
}

type Morning = {
  projects?: string[];
  tabIsBusy?: boolean[];
  /** A process that restarts its server keeps its id. A new one does not. */
  runsAgain?: boolean;
};

const checkMorning = ({
  projects = ["Acme"],
  tabIsBusy = [false],
  runsAgain = false,
}: Morning) =>
  checkProperty(
    (draw) => {
      const registry = new LauncherAttachRegistry({ now: () => 0 });
      const tab = new Tab(registry);
      let process = 1;
      const start = () =>
        registry.attach({ attachId: `process ${process}`, server: SERVER });
      const quit = () => {
        registry.release(`process ${process}`);
        tab.connectedIn.delete(`process ${process}`);
      };
      const steps: Record<string, () => void> = {
        "the dev command starts": start,
        "the dev command quits": quit,
        "the person opens a project": () => {
          tab.project = draw.pick(projects);
          draw.note(`it is ${tab.project}`);
        },
      };
      if (runsAgain)
        steps["the dev command quits and is run again"] = () => {
          quit();
          process++;
          start();
        };
      draw.many(8, () => {
        const step = draw.pick(Object.keys(steps));
        draw.note(step);
        steps[step]!();
        tab.ask();
        if (draw.pick(tabIsBusy)) draw.note("the tab is busy");
        else tab.work();
      });
      tab.work();
      for (const project of tab.connectedIn.values())
        if (!tab.added.has(project))
          return "a running dev command keeps its server";

      draw.note("the dev command quits, and the person opens every project");
      quit();
      if (tab.added.size) draw.saw("something to remove");
      for (tab.project of projects) {
        tab.ask();
        tab.work();
      }
      if (tab.added.size) return "no server it added is left behind";
    },
    { runs: 2_000, seed: 1 },
  );

it("removes the server when the dev command quits", async () => {
  const report = await checkMorning({});
  expect(report.saw["something to remove"]).toBeGreaterThan(300);
});

// Expected failures until the fixes land (PP-447). Remove `.fails` with them.
it.fails("keeps it when the command is run again right away", async () => {
  await checkMorning({ runsAgain: true });
});

it.fails("removes it from every project it was added to", async () => {
  await checkMorning({ projects: ["Acme", "Billing"] });
});

it.fails("keeps it when the command restarts and the tab is busy", async () => {
  await checkMorning({ tabIsBusy: [false, true] });
});
