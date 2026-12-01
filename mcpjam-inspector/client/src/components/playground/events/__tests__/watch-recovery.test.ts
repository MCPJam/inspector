import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlaygroundEventBinding } from "../PlaygroundEventsProvider";
import { reconnectWatched, watchNotice } from "../watch-recovery";

function binding(
  overrides: Partial<PlaygroundEventBinding> = {},
): PlaygroundEventBinding {
  return {
    id: "watch-1",
    saved: true,
    subscriptionId: "sub-1",
    logicalId: "esub_1",
    serverName: "flights",
    eventName: "flight.delayed",
    instructions: "Rebook me",
    enabled: true,
    afterSeq: 10,
    agentScope: "chat-1:",
    ownerScope: "project::true",
    event: { name: "flight.delayed", delivery: [] },
    ...overrides,
  };
}

function reconnect(overrides: Partial<Parameters<typeof reconnectWatched>[0]> = {}) {
  const notice = vi.fn();
  const ensure = vi.fn(async () => ({
    readyServerNames: ["flights"],
    missingServerNames: [] as string[],
    failedServerNames: [] as string[],
    reauthServerNames: [] as string[],
  }));
  const options: Parameters<typeof reconnectWatched>[0] = {
    hosted: true,
    conversationId: "chat-1",
    bindings: [binding()],
    servers: { flights: { connectionStatus: "disconnected" } },
    tried: new Set<string>(),
    ensure,
    openConversation: () => "chat-1",
    notice,
    ...overrides,
  };
  return { options, notice, ensure: (options.ensure ?? ensure) as typeof ensure };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("reconnecting saved connections' servers after a reload", () => {
  it("reconnects a saved connection's server once in hosted mode", async () => {
    const { options, ensure } = reconnect();
    reconnectWatched(options);
    reconnectWatched({
      ...options,
      servers: { flights: { connectionStatus: "failed" } },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(ensure).toHaveBeenCalledWith(["flights"]);
  });

  it("never reconnects in local mode, where a reload keeps the connection", () => {
    const { options, ensure } = reconnect({ hosted: false });
    reconnectWatched(options);
    expect(ensure).not.toHaveBeenCalled();
  });

  it("says what to do when the server needs sign-in again", async () => {
    const { options, notice } = reconnect({
      ensure: async () => ({
        readyServerNames: [],
        missingServerNames: [],
        reauthServerNames: ["flights"],
      }),
    });
    reconnectWatched(options);
    await vi.advanceTimersByTimeAsync(0);
    expect(notice).toHaveBeenCalledWith(
      "watch-1",
      "Sign in to flights again to run its events.",
    );
  });

  it("drops a result that arrives after another conversation opened", async () => {
    let open = "chat-1";
    const { options, notice } = reconnect({
      ensure: async () => ({
        readyServerNames: [],
        missingServerNames: [],
        reauthServerNames: ["flights"],
      }),
      openConversation: () => open,
    });
    reconnectWatched(options);
    open = "chat-2";
    await vi.advanceTimersByTimeAsync(0);
    expect(notice).not.toHaveBeenCalled();
  });

  it("gives a result only to the connections it was asked for", async () => {
    const asked = binding({ id: "watch-1" });
    const { options, notice } = reconnect({
      bindings: [asked],
      ensure: async () => ({
        readyServerNames: [],
        missingServerNames: [],
        reauthServerNames: ["flights"],
      }),
    });
    reconnectWatched(options);
    await vi.advanceTimersByTimeAsync(0);
    expect(notice.mock.calls.map(([id]) => id)).toEqual(["watch-1"]);
  });
});

describe("what a saved connection's row can't say", () => {
  it("says when this local app isn't running the connection's subscription", () => {
    expect(
      watchNotice(binding(), {
        hosted: false,
        localSubscriptions: new Set(["another-subscription"]),
        gaps: [],
      }),
    ).toBe(
      "Connect the event again. This local app isn't running this event connection.",
    );
  });

  it("says when the inbox has a gap past the connection's position", () => {
    expect(
      watchNotice(binding(), {
        hosted: true,
        localSubscriptions: null,
        gaps: [{ fromSeq: 11, toSeq: 40, at: 0 }],
      }),
    ).toBe("Some events expired before the Playground received them.");
    expect(
      watchNotice(binding({ afterSeq: 40 }), {
        hosted: true,
        localSubscriptions: null,
        gaps: [{ fromSeq: 11, toSeq: 40, at: 0 }],
      }),
    ).toBeUndefined();
  });

  it("says nothing for a page-memory connection", () => {
    expect(
      watchNotice(binding({ saved: false }), {
        hosted: false,
        localSubscriptions: new Set(),
        gaps: [{ fromSeq: 1, toSeq: 99, at: 0 }],
      }),
    ).toBeUndefined();
  });
});
