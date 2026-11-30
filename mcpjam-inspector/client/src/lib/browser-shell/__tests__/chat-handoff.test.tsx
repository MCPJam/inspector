import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  agentHoldsBrowser,
  releaseBrowserForChat,
  withBrowserForAgent,
  useBrowserChatHandoff,
  runBrowserCommandWithHandoff,
} from "../chat-handoff";

it("retains background commands across renderer mounts and panel closure", async () => {
  const release = vi.fn(async () => {});
  await runBrowserCommandWithHandoff({
    projectId: "background",
    sessionId: "b",
    send: async () => {},
    release,
  });
  const view = renderHook(() =>
    useBrowserChatHandoff({
      projectId: "background",
      sessionId: "b",
      holding: false,
      release: async () => true,
    }),
  );
  view.unmount();
  await releaseBrowserForChat("background", "b");
  await releaseBrowserForChat("background", "b");
  expect(release).toHaveBeenCalledOnce();
});

it("shares concurrent background handoffs even when the command response is lost", async () => {
  const release = vi.fn(async () => {});
  await expect(
    runBrowserCommandWithHandoff({
      projectId: "lost-response",
      sessionId: "b",
      send: async () => {
        throw new Error("offline");
      },
      release,
    }),
  ).rejects.toThrow("offline");
  await Promise.all([
    releaseBrowserForChat("lost-response", "b"),
    releaseBrowserForChat("lost-response", "b"),
  ]);
  expect(release).toHaveBeenCalledOnce();
});

it("awaits handoff only for the matching conversation", async () => {
  let finish!: (ok: boolean) => void;
  const release = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  const view = renderHook(() =>
    useBrowserChatHandoff({
      projectId: "p1",
      sessionId: "a",
      holding: true,
      release,
    }),
  );
  await releaseBrowserForChat("p1", "b");
  await releaseBrowserForChat("p2", "a");
  expect(release).not.toHaveBeenCalled();
  let sent = false;
  const send = releaseBrowserForChat("p1", "a").then(() => {
    sent = true;
  });
  expect(release).toHaveBeenCalledOnce();
  expect(sent).toBe(false);
  finish(true);
  await send;
  expect(sent).toBe(true);
  view.unmount();
});

it("keeps a closed pane's held browser available for automatic handoff", async () => {
  const release = vi.fn(async () => true);
  const view = renderHook(() =>
    useBrowserChatHandoff({
      projectId: "closed",
      sessionId: "a",
      holding: true,
      release,
    }),
  );
  view.unmount();
  await releaseBrowserForChat("closed", "a");
  await releaseBrowserForChat("closed", "a");
  expect(release).toHaveBeenCalledOnce();
});

it("fails the preflight when release fails, allowing a retry", async () => {
  const release = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const view = renderHook(() =>
    useBrowserChatHandoff({
      projectId: "failed",
      sessionId: "a",
      holding: true,
      release,
    }),
  );
  await expect(releaseBrowserForChat("failed", "a")).rejects.toThrow(
    "Couldn't return browser control",
  );
  await releaseBrowserForChat("failed", "a");
  expect(release).toHaveBeenCalledTimes(2);
  view.unmount();
});

it("leaves another holder alone", async () => {
  const release = vi.fn(async () => true);
  const view = renderHook(() =>
    useBrowserChatHandoff({
      projectId: "other",
      sessionId: "a",
      holding: false,
      release,
    }),
  );
  await act(async () => releaseBrowserForChat("other", "a"));
  expect(release).not.toHaveBeenCalled();
  view.unmount();
});

it("retains the old conversation's release without letting it update the new pane", async () => {
  const currentChecks: boolean[] = [];
  const release = vi.fn(async (isCurrent: () => boolean) => {
    currentChecks.push(isCurrent());
    return true;
  });
  const view = renderHook(
    ({ sessionId }) =>
      useBrowserChatHandoff({
        projectId: "switch",
        sessionId,
        holding: true,
        release,
      }),
    { initialProps: { sessionId: "a" } },
  );
  view.rerender({ sessionId: "b" });
  await releaseBrowserForChat("switch", "a");
  await releaseBrowserForChat("switch", "b");
  expect(currentChecks).toEqual([false, true]);
  view.unmount();
});

it("retries a failed release after the pane has closed", async () => {
  const release = vi
    .fn()
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue(true);
  const view = renderHook(() =>
    useBrowserChatHandoff({
      projectId: "offline",
      sessionId: "a",
      holding: true,
      release,
    }),
  );
  view.unmount();
  await expect(releaseBrowserForChat("offline", "a")).rejects.toThrow(
    "Offline",
  );
  await expect(releaseBrowserForChat("offline", "a")).resolves.toBeUndefined();
  await releaseBrowserForChat("offline", "a");
  expect(release).toHaveBeenCalledTimes(2);
});

it.each([true, false])(
  "shares concurrent releases and allows retry after failure: %s",
  async (succeeds) => {
    let finish!: (ok: boolean) => void;
    const release = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    const view = renderHook(() =>
      useBrowserChatHandoff({
        projectId: `concurrent-${succeeds}`,
        sessionId: "a",
        holding: true,
        release,
      }),
    );
    const first = releaseBrowserForChat(`concurrent-${succeeds}`, "a");
    const second = releaseBrowserForChat(`concurrent-${succeeds}`, "a");
    expect(release).toHaveBeenCalledOnce();
    const outcomes = Promise.allSettled([first, second]);
    finish(succeeds);
    expect((await outcomes).map((result) => result.status)).toEqual(
      succeeds ? ["fulfilled", "fulfilled"] : ["rejected", "rejected"],
    );
    if (!succeeds) {
      const retry = releaseBrowserForChat(`concurrent-${succeeds}`, "a");
      expect(release).toHaveBeenCalledTimes(2);
      finish(true);
      await retry;
    }
    view.unmount();
  },
);

it("keeps the browser for the agent until its task ends, then lets the pane take it", async () => {
  const release = vi.fn(async () => true);
  const view = renderHook(() =>
    useBrowserChatHandoff({ projectId: "save", sessionId: "s", holding: true, release }),
  );
  let finish!: (value: string) => void;
  const running = withBrowserForAgent("save", "s", () => {
    expect(release).toHaveBeenCalledOnce();
    expect(agentHoldsBrowser("save", "s")).toBe(true);
    return new Promise<string>((resolve) => {
      finish = resolve;
    });
  });
  expect(agentHoldsBrowser("save", "s")).toBe(true);
  expect(agentHoldsBrowser("save", "other")).toBe(false);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  finish("saved");
  await expect(running).resolves.toBe("saved");
  expect(agentHoldsBrowser("save", "s")).toBe(false);
  view.unmount();
});

it("runs the agent's task when a release never answers, and still frees the browser after a failure", async () => {
  // The deadline is the abort signal the release request carries.
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  const signals: Array<AbortSignal | undefined> = [];
  try {
    const view = renderHook(() =>
      useBrowserChatHandoff({
        projectId: "stuck",
        sessionId: "s",
        holding: true,
        release: (_isCurrent, signal) => {
          signals.push(signal);
          return new Promise<boolean>(() => {});
        },
      }),
    );
    const task = vi.fn(async () => {
      throw new Error("409");
    });
    const running = withBrowserForAgent("stuck", "s", task);
    const outcome = expect(running).rejects.toThrow("409");
    expect(timeout).toHaveBeenCalledWith(10_000);
    await vi.waitFor(() => expect(signals).toEqual([deadline.signal]));
    expect(task).not.toHaveBeenCalled();
    deadline.abort();
    await outcome;
    expect(task).toHaveBeenCalledOnce();
    expect(agentHoldsBrowser("stuck", "s")).toBe(false);
    view.unmount();
  } finally {
    timeout.mockRestore();
  }
});
