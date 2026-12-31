import { expect, it } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import type { LauncherDecision } from "../../../../shared/launcher-attach.js";
import {
  ABANDONED_TTL_MS,
  CLAIM_TIMEOUT_MS,
  LauncherAttachRegistry,
  TAB_TTL_MS,
} from "../registry.js";

/**
 * Random mornings with two dev commands and three tabs. The tabs behave like
 * ours do: they save into the project they show, report it, and undo what they
 * are told to. However it goes, quitting the dev commands leaves nothing they
 * added behind.
 */
const PROJECTS = ["acme", "billing"];
const COMMANDS = ["api", "docs"];

class Tab {
  project = "acme";
  signedIn = true;
  focusedAt = 0;
  lastPoll = -Infinity;
  /** Requests it was handed, then those it took, then those it has saved. */
  offered = new Set<string>();
  working = new Map<string, LauncherDecision | undefined>();
  constructor(readonly id: string) {}
}

function morning(draw: Draw) {
  let now = 1_000_000;
  const registry = new LauncherAttachRegistry({ now: () => now });
  const tabs = ["t1", "t2", "t3"].map((id) => new Tab(id));
  const running = new Set<string>();
  /** `command|project` for every entry a dev command added. */
  const saved = new Set<string>();
  /** The project each running command is connected in. */
  const inUse = new Map<string, string>();
  const holder = new Map<string, Tab>();
  let broken: string | undefined;

  const alive = (tab: Tab) => now - tab.lastPoll <= TAB_TTL_MS;

  function poll(tab: Tab) {
    // Signed out, it loses its claim as if it had closed.
    tab.lastPoll = tab.signedIn ? now : -Infinity;
    const { tasks, cancelledAttachIds, waitingForSignIn } = registry.poll(
      tab.id,
      {
        focusedAt: tab.focusedAt,
        signedIn: tab.signedIn,
        project: tab.signedIn ? { id: tab.project, name: tab.project } : null,
      },
    );
    draw.note(
      `${tab.id} (${tab.signedIn ? tab.project : "signed out"}) polls: ` +
        `${tasks.map((task) => `${task.kind} ${task.attachId}`).join(", ") || "nothing"}` +
        `${cancelledAttachIds.length ? `, drop ${cancelledAttachIds}` : ""}`,
    );
    for (const id of cancelledAttachIds) {
      tab.offered.delete(id);
      if (holder.get(id) === tab) holder.delete(id);
      // One it is already saving cannot be stopped; it reports that later.
      if (!tab.working.get(id)) tab.working.delete(id);
    }
    if (tasks.length && !tab.signedIn) broken = "a signed-out tab gets no work";
    if (tab.signedIn && waitingForSignIn.length) {
      broken = "a signed-in tab is not asked to sign in";
    }
    for (const task of tasks) {
      if (task.kind === "attach") {
        if (!running.has(task.attachId)) broken = "only a running one is saved";
        tab.offered.add(task.attachId);
        continue;
      }
      if (task.decision.projectId !== tab.project) {
        broken = "an undo goes to a tab that shows the project";
      }
      if (inUse.get(task.attachId) === tab.project) {
        broken = "an undo never takes what a running command uses";
      }
      if (task.decision.createdByAttach) {
        saved.delete(`${task.attachId}|${tab.project}`);
        draw.saw("undone");
      }
      registry.released(task.attachId, tab.id, task.decision.projectId);
    }
  }

  function claim(tab: Tab, id: string) {
    tab.offered.delete(id);
    if (tab.working.has(id)) return;
    const refused = registry.claim(id, tab.id);
    draw.note(`${tab.id} takes ${id}: ${refused ?? "yes"}`);
    if (refused) return;
    const other = holder.get(id);
    if (other && other !== tab && alive(other)) {
      broken = "one request is one tab's at a time";
    }
    holder.set(id, tab);
    tab.working.set(id, undefined);
  }

  function save(tab: Tab, id: string) {
    if (tab.working.get(id)) return;
    const entry = `${id}|${tab.project}`;
    const decision = {
      projectId: tab.project,
      projectName: tab.project,
      serverName: id,
      createdByAttach: !saved.has(entry),
    };
    saved.add(entry);
    tab.working.set(id, decision);
    const refused = registry.result(id, {
      tabId: tab.id,
      outcome: "saved",
      decision,
    });
    draw.note(`${tab.id} saves ${entry}: ${refused ?? "noted"}`);
  }

  /** The developer picked a project that another tab shows. */
  function route(tab: Tab, id: string) {
    const project = PROJECTS.find((name) => name !== tab.project)!;
    const refused = registry.route(id, tab.id, project);
    draw.note(`${tab.id} sends ${id} to ${project}: ${refused ?? "yes"}`);
    tab.working.delete(id);
    if (!refused) holder.delete(id);
  }

  function finish(tab: Tab, id: string) {
    save(tab, id);
    const decision = tab.working.get(id)!;
    tab.working.delete(id);
    const held = holder.get(id) === tab;
    if (held) holder.delete(id);
    const failed = draw.choice(1) === 1;
    const refused = registry.result(
      id,
      failed
        ? { tabId: tab.id, outcome: "failed", message: "no", decision }
        : { tabId: tab.id, outcome: "connected", decision },
    );
    draw.note(`${tab.id} finishes ${id}: ${refused ?? "noted"}`);
    if (held && !refused && registry.state(id)?.status === "connected") {
      inUse.set(id, decision.projectId);
    }
    // What nobody will ask it to undo, a tab undoes itself.
    if (refused && decision.createdByAttach) {
      saved.delete(`${id}|${decision.projectId}`);
    }
  }

  function start(id: string) {
    draw.note(`${id} starts`);
    running.add(id);
    inUse.delete(id);
    registry.attach({ attachId: id, server: { name: id, url: "http://h/" } });
  }

  function quit(id: string) {
    draw.note(`${id} quits`);
    running.delete(id);
    inUse.delete(id);
    holder.delete(id);
    registry.release(id);
  }

  return {
    tabs,
    saved,
    running,
    registry,
    poll,
    claim,
    route,
    finish,
    save,
    start,
    quit,
    wait: (ms: number) => {
      draw.note(`${ms} ms pass`);
      now += ms;
    },
    broken: () => broken,
  };
}

it("undoes everything a dev command added once it quits", async () => {
  const report = await checkProperty(
    (draw) => {
      const it = morning(draw);
      for (let left = draw.choice(60); left >= 0; left--) {
        const tab = draw.pick(it.tabs);
        const id = draw.pick(COMMANDS);
        const next = draw.pick([
          "poll",
          "work",
          "work",
          "start",
          "quit",
          "wait",
          "look",
        ] as const);
        if (next === "poll") it.poll(tab);
        else if (next === "start") it.start(id);
        else if (next === "quit") it.quit(id);
        else if (next === "wait") {
          it.wait(draw.pick([1_000, CLAIM_TIMEOUT_MS + 1, TAB_TTL_MS + 1]));
        } else if (next === "look") {
          tab.project = draw.pick(PROJECTS);
          tab.signedIn = draw.choice(4) < 4;
          tab.focusedAt = left;
        } else {
          const [offer] = tab.offered;
          const [job] = tab.working.keys();
          const unsaved = job && !tab.working.get(job);
          if (unsaved && draw.choice(3) === 3) it.route(tab, job);
          else if (job && draw.choice(1)) it.finish(tab, job);
          else if (job) it.save(tab, job);
          else if (offer) it.claim(tab, offer);
        }
        const broken = it.broken();
        if (broken) return broken;
      }

      // Everyone finishes what they were doing, and the dev commands quit.
      for (const id of COMMANDS) it.quit(id);
      for (const tab of it.tabs) {
        for (const id of [...tab.working.keys()]) it.finish(tab, id);
      }
      if (it.saved.size) draw.saw("something to undo");
      for (const project of [...PROJECTS, ...PROJECTS]) {
        Object.assign(it.tabs[0]!, { project, signedIn: true });
        it.wait(TAB_TTL_MS + 1);
        it.poll(it.tabs[0]!);
      }
      if (it.saved.size) return "nothing is left behind";
      // A tab that dropped a request before saving never says so.
      it.wait(ABANDONED_TTL_MS + 1);
      if (
        COMMANDS.some((id) => it.registry.releaseState(id).status !== "done")
      ) {
        return "and MCPJam knows it is done";
      }
      return it.broken();
    },
    { runs: 20_000, seed: 20261233 },
  );
  expect(report.saw["something to undo"]).toBeGreaterThan(500);
});
