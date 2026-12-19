import { describe, expect, it, vi } from "vitest";
import { PlatformApiClient } from "../client.js";
import { runEvalSuiteOperation } from "../operations.js";

const project = { id: "p1", name: "Project", organizationId: "org1" };
const suite = { id: "s1", name: "Suite", projectId: "p1" };
const localServers = [{ name: "echo", serverId: "srv_local" }];

function fixture(
  environmentIds: string[] = [],
  hosts: Array<{ id: string; name: string }> = []
) {
  const writes: Array<{ path: string; body: unknown }> = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body ?? "{}"));
      writes.push({ path, body });
      if (path.endsWith("/local-servers")) {
        return Response.json({ serverId: "srv_local", name: body.name });
      }
      return Response.json({ runId: "run1", status: "running", servers: [] });
    }
    if (path.endsWith("/projects")) return Response.json({ items: [project] });
    if (path.endsWith("/eval-suites")) return Response.json({ items: [suite] });
    if (path.endsWith("/eval-suites/s1"))
      return Response.json({ ...suite, hosts, environmentIds });
    if (path.endsWith("/environments")) return Response.json({ items: [] });
    if (/\/environments\/env/.test(path))
      return Response.json({ id: path.split("/").pop(), name: null });
    if (path.endsWith("/run-disclosure"))
      return Response.json({ contractVersion: 1 });
    throw new Error(`Unexpected request ${path}`);
  });
  const client = new PlatformApiClient({
    baseUrl: "https://example.test/api/v1",
    getAuth: () => "test-key",
    fetch,
  });
  return { client, writes, fetch };
}

describe("run_eval_suite with servers on the caller's machine", () => {
  it("sends the bindings with the suite's own servers", async () => {
    const f = fixture();
    await runEvalSuiteOperation.execute(
      { project: "p1", suite: "s1", localServers },
      f
    );
    expect(f.writes).toEqual([
      {
        path: "/api/v1/projects/p1/eval-runs",
        body: expect.objectContaining({ suiteId: "s1", localServers }),
      },
    ]);
  });

  it("sends them with the suite's one environment", async () => {
    const f = fixture(["env1"]);
    await runEvalSuiteOperation.execute(
      { project: "p1", suite: "s1", localServers },
      f
    );
    expect(f.writes[0]?.body).toMatchObject({
      environmentId: "env1",
      localServers,
    });
  });

  it.each([
    { servers: ["echo"] },
    { environments: ["env1", "env2"] },
    { client: "Codex" },
    { allAttached: true },
    { refreshSnapshot: true },
  ])("refuses %o before any request", async (extra) => {
    const f = fixture(["env1"]);
    await expect(
      runEvalSuiteOperation.execute(
        { project: "p1", suite: "s1", localServers, ...extra },
        f
      )
    ).rejects.toThrow(/Servers on your machine run in one run/);
    expect(f.fetch).not.toHaveBeenCalled();
  });

  it("refuses a suite whose only target is a client", async () => {
    const f = fixture([], [{ id: "h1", name: "Codex" }]);
    await expect(
      runEvalSuiteOperation.execute(
        { project: "p1", suite: "s1", localServers },
        f
      )
    ).rejects.toThrow(/Servers on your machine run in one run/);
    expect(f.writes).toEqual([]);
  });
});

describe("local server client calls", () => {
  it("opens and closes the caller's local server by project", async () => {
    const f = fixture();
    await f.client.openLocalServer({ projectId: "p1", name: "echo", kind: "stdio" });
    await f.client.closeLocalServer({ projectId: "p1", serverId: "srv_local" });
    expect(f.writes).toEqual([
      {
        path: "/api/v1/projects/p1/local-servers",
        body: { name: "echo", kind: "stdio" },
      },
      {
        path: "/api/v1/projects/p1/local-servers/srv_local/close",
        body: {},
      },
    ]);
  });
});
