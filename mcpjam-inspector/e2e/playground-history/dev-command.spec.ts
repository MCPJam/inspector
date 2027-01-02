import path from "node:path";
import { expect, test } from "@playwright/test";

// This case has no page: it runs the judged build's own launcher routes from
// its source, and plays the part of the browser tab that polls them.
const build = process.env.PLAYGROUND_BUILD_DIR;
const source = build ? path.dirname(path.resolve(build)) : path.resolve(__dirname, "../..");

const projects = {
  weather: { id: "project-weather", name: "Weather Assistant" },
  travel: { id: "project-travel", name: "Travel Assistant" },
};
type Project = (typeof projects)[keyof typeof projects];
type Task = { kind: string; attachId: string; decision?: { projectId: string } };

test("PH-10 quitting a dev command removes its server from a project left earlier", async () => {
  const record = (description: string) =>
    test.info().annotations.push({ type: "verdict", description });
  let removed: string[] = [];
  try {
    await test.step("setup", async () => {
      const { createLauncherRoutes } = await import(`${source}/server/routes/mcp/launcher.ts`);
      const { LauncherAttachRegistry } = await import(
        `${source}/server/services/launcher-attach/registry.ts`
      );
      const routes = createLauncherRoutes(new LauncherAttachRegistry());
      const send = async (method: string, url: string, body?: unknown) => {
        const response = await routes.request(url, {
          method,
          headers: { "Content-Type": "application/json" },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        expect(response.ok, `${method} ${url} answered ${response.status}`).toBe(true);
        return response.json();
      };
      const tabId = "tab";
      const attachId = "dev-command";
      const show = async (project: Project): Promise<Task[]> =>
        (await send("POST", `/tabs/${tabId}/poll`, { focusedAt: 1, signedIn: true, project })).tasks;
      const start = async (project: Project) => {
        await show(project);
        await send("POST", "/attach", {
          attachId,
          server: { name: "Weather", url: "http://localhost:3001/mcp" },
        });
        expect((await show(project)).map(({ kind }) => kind)).toContain("attach");
        await send("POST", `/attach/${attachId}/claim`, { tabId });
        const decision = {
          projectId: project.id,
          projectName: project.name,
          serverName: "Weather",
          createdByAttach: true,
        };
        for (const outcome of ["saved", "connected"])
          await send("POST", `/attach/${attachId}/result`, { tabId, outcome, decision });
      };
      // Start in one project, switch, and let the dev command restart.
      await start(projects.weather);
      await start(projects.travel);
      await send("DELETE", `/attach/${attachId}`);
      // Open each project again; the tab is told what to take out of it.
      for (const project of [projects.travel, projects.weather]) {
        for (const task of await show(project)) {
          if (task.kind !== "release" || !task.decision) continue;
          removed.push(task.decision.projectId);
          await send("POST", `/attach/${attachId}/released`, {
            tabId,
            projectId: task.decision.projectId,
          });
        }
      }
      expect(removed, "the project in use is always cleaned up").toContain(projects.travel.id);
    });
  } catch (error) {
    record("inconclusive");
    throw error;
  }
  const healthy = removed.includes(projects.weather.id);
  record(healthy ? "healthy" : "symptom");
  expect(healthy, "the earlier project still has the dev command's server").toBe(true);
});
