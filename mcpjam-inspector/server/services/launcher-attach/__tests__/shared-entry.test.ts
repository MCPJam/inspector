import { describe, expect, it } from "vitest";
import { LauncherAttachRegistry } from "../registry.js";

function setup() {
  const registry = new LauncherAttachRegistry();
  const server = { name: "demo", url: "http://localhost:7102/" };
  function poll(tabId: string, projectId: string, focusedAt = 1) {
    return registry.poll(tabId, {
      focusedAt,
      signedIn: true,
      project: { id: projectId, name: projectId },
    }).tasks;
  }
  function connect(
    attachId: string,
    projectId: string,
    createdByAttach: boolean,
    target = server,
  ) {
    poll("tab", projectId);
    registry.attach({ attachId, server: target });
    expect(registry.claim(attachId, "tab")).toBeUndefined();
    expect(
      registry.result(attachId, {
        tabId: "tab",
        outcome: "connected",
        decision: {
          projectId,
          projectName: projectId,
          serverName: target.name,
          createdByAttach,
        },
      }),
    ).toBeUndefined();
  }
  return { registry, server, poll, connect };
}

describe("cleanup of a shared launcher entry", () => {
  it.each([true, false])(
    "leaves a shared server alone until its last command exits (created %s)",
    (created) => {
      const { connect, poll, registry, server } = setup();
      connect("first", "A", created);
      connect("second", "A", false, {
        ...server,
        url: "HTTP://LOCALHOST:7102",
      });
      connect("first", "B", true);
      expect(poll("tab", "A")).toEqual([]);
      expect(registry.state("second")).toMatchObject({
        status: "connected",
        projectName: "A",
      });
      registry.release("second");
      expect(poll("tab", "A")).toMatchObject([
        {
          kind: "release",
          decision: { projectId: "A", createdByAttach: created },
        },
      ]);
      expect(registry.released("second", "tab", "A")).toBeUndefined();
      expect(poll("tab", "A")).toEqual([]);
      registry.release("first");
      expect(poll("tab", "B")).toMatchObject([
        { kind: "release", decision: { projectId: "B" } },
      ]);
    },
  );

  it("resumes the latest project when a tab closed during an earlier removal", () => {
    const { registry, server, connect, poll } = setup();
    connect("first", "A", true);
    registry.release("first");
    expect(poll("tab", "A")).toMatchObject([{ kind: "release" }]);
    registry.attach({ attachId: "first", server });
    registry.closeTab("tab");
    connect("first", "B", true);
    registry.release("first");
    registry.attach({ attachId: "first", server });
    expect(poll("tab", "B")).toMatchObject([
      { kind: "attach", decision: { projectId: "B" } },
    ]);
    expect(poll("old", "A")).toMatchObject([
      { kind: "release", decision: { projectId: "A" } },
    ]);
  });

  it("passes cleanup responsibility through successive owners", () => {
    const { connect, poll, registry } = setup();
    connect("first", "A", true);
    connect("second", "A", false);
    connect("third", "A", false);
    for (const id of ["first", "second"]) {
      registry.release(id);
      expect(registry.releaseState(id).status).toBe("done");
      expect(poll("tab", "A")).toEqual([]);
    }
    registry.release("third");
    expect(poll("tab", "A")).toMatchObject([
      { kind: "release", decision: { createdByAttach: true } },
    ]);
  });

  it("does not transfer ownership to a replacement with a different URL", () => {
    const { connect, registry, server, poll } = setup();
    connect("old", "A", true);
    connect("new", "A", false, { ...server, url: "http://localhost:7103/" });
    registry.release("old");
    expect(poll("tab", "A")).toMatchObject([
      { attachId: "old", kind: "release" },
    ]);
    registry.released("old", "tab", "A");
    registry.release("new");
    expect(poll("tab", "A")).toMatchObject([
      { decision: { createdByAttach: false } },
    ]);
  });

  it("refuses a stale offer once removal starts, even for a different command", () => {
    const { registry, poll, server, connect } = setup();
    connect("first", "A", true);
    registry.release("first");
    registry.closeTab("tab");
    registry.attach({ attachId: "second", server });
    expect(poll("remove", "A").some((t) => t.kind === "release")).toBe(true);
    expect(registry.claim("second", "remove")).toBe("not_assigned");
    expect(registry.released("first", "remove", "A")).toBeUndefined();
    expect(poll("remove", "A").some((t) => t.attachId === "second")).toBe(true);
    expect(registry.claim("second", "remove")).toBeUndefined();
  });

  it("hands an undelivered cleanup to a new command that reuses the entry", () => {
    const { registry, poll, server, connect } = setup();
    connect("first", "A", true);
    registry.release("first");
    registry.attach({ attachId: "second", server });
    expect(registry.claim("second", "tab")).toBeUndefined();
    registry.result("second", {
      tabId: "tab",
      outcome: "connected",
      decision: {
        projectId: "A",
        projectName: "A",
        serverName: "demo",
        createdByAttach: false,
      },
    });
    expect(poll("tab", "A")).toEqual([]);
    registry.release("second");
    expect(poll("tab", "A")).toMatchObject([
      {
        attachId: "second",
        kind: "release",
        decision: { createdByAttach: true },
      },
    ]);
  });

  it("resumes a deferred undo after the competing claim fails", () => {
    const { registry, server, connect, poll } = setup();
    connect("first", "A", true);
    registry.attach({ attachId: "second", server });
    registry.claim("second", "tab");
    registry.release("first");
    expect(poll("tab", "A")).toEqual([]);
    registry.result("second", {
      tabId: "tab",
      outcome: "failed",
      message: "cancelled",
    });
    expect(poll("tab", "A")).toMatchObject([
      { kind: "release", attachId: "first" },
    ]);
  });

  it("holds an undelivered undo while a restart is deciding whether to reuse it", () => {
    const { registry, connect, poll, server } = setup();
    connect("first", "A", true);
    connect("first", "B", true);
    poll("other", "B", 2);
    registry.attach({ attachId: "first", server });
    expect(registry.claim("first", "other")).toBeUndefined();
    // The claiming tab switches before deciding. A second tab can poll before the save.
    poll("other", "A", 2);
    expect(poll("tab", "A", 3)).toEqual([]);
    expect(poll("other", "A", 2)).toEqual([]);
    registry.result("first", {
      tabId: "other",
      outcome: "connected",
      decision: {
        projectId: "A",
        projectName: "A",
        serverName: "demo",
        createdByAttach: false,
      },
    });
    expect(poll("tab", "A")).toEqual([]);
    registry.release("first");
    expect(poll("other", "A", 4)).toMatchObject([
      { decision: { createdByAttach: true } },
    ]);
  });
});
