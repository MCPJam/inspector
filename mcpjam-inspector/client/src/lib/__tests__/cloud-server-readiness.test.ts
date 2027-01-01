import { describe, expect, it } from "vitest";
import { describeCloudServerBlock } from "../cloud-server-readiness";

describe("describeCloudServerBlock", () => {
  it("says nothing when there is nothing to say", () => {
    expect(describeCloudServerBlock({ status: "ok" })).toBeNull();
  });

  it("tells the empty case to connect a server", () => {
    const copy = describeCloudServerBlock({
      status: "no_servers",
      labels: ["Claude", "Cursor"],
      attachable: [],
      poolSize: 0,
    });
    expect(copy?.message).toBe(
      "Claude and Cursor have no servers to run against.",
    );
    // The imperative moved to the action button (BB-63).
    expect(copy?.action?.label).toMatch(/connect a server/i);
  });

  // The distinction SUTB-5 asks for: the server EXISTS, and the next step is
  // reachability rather than connecting anything.
  it("tells the local-only case why the cloud can't reach it", () => {
    const copy = describeCloudServerBlock({
      status: "unrunnable_servers",
      labels: ["Staging"],
      serverNames: ["Fetch"],
    });
    expect(copy?.message).toContain("Staging");
    expect(copy?.message).toContain("Fetch");
    expect(copy?.detail).toMatch(/MCPJam's cloud/);
    expect(copy?.detail).toMatch(/tunnel/i);
  });
});

describe("describeCloudServerBlock points at the fix the user can take (BB-63)", () => {
  const target = { status: "no_servers" as const, labels: ["MCPJam"] };

  it("names the server the project already has instead of asking for a new one", () => {
    const copy = describeCloudServerBlock({
      ...target,
      attachable: ["Notion"],
      poolSize: 1,
    });
    const text = `${copy?.message} ${copy?.detail}`;
    expect(text).toContain("Notion");
    // The defect verbatim: this user HAS a server. "Connect a server" is an
    // instruction to redo work already done.
    expect(text).not.toMatch(/connect a server/i);
  });

  it("names a couple of servers and counts the rest rather than listing everything", () => {
    const copy = describeCloudServerBlock({
      ...target,
      attachable: ["Notion", "Linear", "Sentry", "Stripe"],
      poolSize: 4,
    });
    const text = `${copy?.message} ${copy?.detail}`;
    expect(text).toContain("Notion");
    expect(text).toContain("Linear");
    expect(text).toMatch(/2 more/);
    expect(text).not.toContain("Stripe");
  });

  it("points an unreachable-only project at reachability, not at connecting more", () => {
    const copy = describeCloudServerBlock({
      ...target,
      attachable: [],
      poolSize: 2,
    });
    const text = `${copy?.message} ${copy?.detail}`;
    expect(text).toMatch(/tunnel/i);
    expect(text).not.toMatch(/connect a server/i);
  });

  /**
   * The jargon guardrail, and the reason it is a test rather than a review
   * note: "A cloud run takes its servers from the client" is the resolver's
   * own model. It is accurate and it is unreadable to someone who has never
   * been told what a client is in MCPJam.
   *
   * Scoped to `no_servers` on purpose — `unrunnable_servers` still says "point the
   * client at that URL", which has the same problem and is outside BB-63.
   */
  it("never explains an empty setup in terms of clients", () => {
    for (const readiness of [
      { ...target, attachable: ["Notion"], poolSize: 1 },
      { ...target, attachable: [], poolSize: 0 },
      { ...target, attachable: [], poolSize: 2 },
    ]) {
      const copy = describeCloudServerBlock(readiness);
      expect(`${copy?.message} ${copy?.detail}`).not.toMatch(/\bclients?\b/i);
    }
  });
});

/**
 * BB-63. "Connect a server and it shows up here" names an action the user
 * cannot take from where they are standing. For an empty project that
 * navigation is unavoidable — there is nothing on this screen to pick — so the
 * least the block can do is make it one click.
 *
 * Only the empty case gets it. A project that HAS servers is fixed by picking
 * one right here, and sending that user to Connect would be the original
 * misdiagnosis wearing a button.
 */
describe("describeCloudServerBlock offers a way out of an empty project (BB-63)", () => {
  it("points an empty project at Connect", () => {
    const copy = describeCloudServerBlock({
      status: "no_servers",
      labels: ["Claude"],
      attachable: [],
      poolSize: 0,
    });
    expect(copy?.action).toEqual({
      label: "Connect a server",
      route: "servers",
    });
  });

  // The prose explains; the button acts. Repeating the imperative in both
  // reads as a stutter.
  it("leaves the imperative to the button", () => {
    const copy = describeCloudServerBlock({
      status: "no_servers",
      labels: ["Claude"],
      attachable: [],
      poolSize: 0,
    });
    expect(copy?.detail).not.toMatch(/connect a server/i);
    expect(copy?.detail).toMatch(/shows up here/i);
  });
});

/**
 * Review finding 1. The catalog arrives on its own query, so "still loading"
 * and "project is empty" reach this module as the same empty array. They lead
 * to opposite advice, and the wrong one ships a button that navigates away.
 */
describe("an unknown catalog is not an empty project (review)", () => {
  it("offers no shortcut and claims nothing while the pool is unknown", () => {
    const copy = describeCloudServerBlock({
      status: "no_servers",
      labels: ["Claude"],
      attachable: [],
      poolSize: null,
    });
    expect(copy?.action).toBeUndefined();
    expect(copy?.tone).toBe("guidance");
    // Neither "connect your first one" nor "expose it over HTTPS" is known to
    // be true yet, so it must say neither.
    expect(copy?.detail).not.toMatch(/connect/i);
    expect(copy?.detail).not.toMatch(/https|tunnel/i);
  });
});

/** Review finding 2. Capping at two costs characters when there are three. */
describe("naming three servers (review)", () => {
  it("spells all three out instead of counting one of them", () => {
    const copy = describeCloudServerBlock({
      status: "no_servers",
      labels: ["Claude"],
      attachable: ["a", "b", "c"],
      poolSize: 3,
    });
    expect(copy?.detail).toContain("a, b and c");
    expect(copy?.detail).not.toMatch(/1 more/);
  });

  it("still counts the tail at four", () => {
    const copy = describeCloudServerBlock({
      status: "no_servers",
      labels: ["Claude"],
      attachable: ["a", "b", "c", "d"],
      poolSize: 4,
    });
    expect(copy?.detail).toMatch(/a, b and 2 more/);
  });
});
