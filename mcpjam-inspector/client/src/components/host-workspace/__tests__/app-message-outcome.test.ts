import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppMessageReplyState } from "@/lib/app-message-dispatch";
import type { PluginMessageIntent } from "@/shared/plugin-message";
const track = vi.hoisted(() => vi.fn());
const authFetch = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({
  info: vi.fn(() => "waiting-toast"),
  dismiss: vi.fn(),
  error: vi.fn(),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/analytics", () => ({ track }));
vi.mock("@/lib/session-token", () => ({ authFetch }));
import { usePluginMessage } from "@/hooks/use-plugin-message";
import { prepareNewAppMessage, withAppMessages } from "../app-message";

const policy = {
  resolvers: {
    resolveEffectiveHostCapabilities: () => ({ message: {} }),
    resolveEffectiveMcpAppsCapabilities: () => ({ message: true }),
  },
};
const params = {
  role: "user",
  content: [{ type: "text", text: "PRIVATE_PROMPT" }],
};
const outcomes = () =>
  track.mock.calls
    .filter((call) => call[0] === "extension_operation_completed")
    .map((call) => call[1]);
function host(
  send: Parameters<typeof withAppMessages>[3]["send"],
  signal?: AbortSignal,
) {
  return withAppMessages(
    policy as never,
    policy as never,
    { instanceToken: "x".repeat(43), messageEnabled: true } as never,
    {
      threadId: "thread",
      isLive: () => !signal?.aborted,
      send,
      signal,
      profile: () => "codex",
    },
  );
}

describe("App message outcomes", () => {
  beforeEach(() => {
    track.mockClear();
    authFetch.mockReset();
  });

  it("records one success per sent message", async () => {
    await host(async () => true).services.sendMessage!(params as never);
    expect(outcomes()).toEqual([
      {
        operation: "app_message",
        host_profile: "codex",
        outcome: "success",
        error_code: "none",
        location: "host_workspace",
      },
    ]);
  });

  it("records one failure when the chat refuses the message", async () => {
    await expect(
      host(async () => false).services.sendMessage!(params as never),
    ).rejects.toThrow();
    expect(outcomes()).toEqual([
      expect.objectContaining({ outcome: "failure", error_code: "refused" }),
    ]);
  });

  it("records one failure when the send throws, without its content", async () => {
    await expect(
      host(async () => {
        throw new Error("PRIVATE_PROMPT failed");
      }).services.sendMessage!(params as never),
    ).rejects.toThrow();
    expect(outcomes()).toEqual([
      expect.objectContaining({ outcome: "failure", error_code: "other" }),
    ]);
    expect(JSON.stringify(track.mock.calls)).not.toContain("PRIVATE");
  });
});

describe("queued App sends", () => {
  const scope = "original";
  type Chat = {
    reply: AppMessageReplyState;
    threadId: string;
    scope: string;
    blocked?: boolean;
  };
  const busy: Chat = { reply: "busy", threadId: "thread", scope };
  const ready: Chat = { ...busy, reply: "ready" };
  const targetNew = { ...params, _meta: { "openai/message": { target: "new" } } };

  function setup(initialProps = busy) {
    const destination = Promise.withResolvers<string | null>();
    const gate = vi.fn(async () => true);
    const begin = vi.fn(() => destination.promise);
    const send = vi.fn(async (_id: string, _intent: PluginMessageIntent) => true);
    const source = new AbortController();
    const origin = vi.fn(() => true);
    const placed = vi.fn(async () => true);
    const view = renderHook(({ reply, threadId, scope, blocked }: Chat) =>
      usePluginMessage({
        threadId,
        scope: threadId,
        disabled: reply === "busy",
        liveBlocked: reply === "busy",
        queue: { scope, readReply: () => reply, blocked: blocked ?? false, captureSource: () => origin },
        gates: [gate],
        draft: placed,
        newDraftBlocked: reply === "busy",
        prepareNew: (intent, isCurrent) =>
          prepareNewAppMessage(
            {
              projectId: "project",
              hostId: "host",
              threadId,
              pluginWorkspace: { version: 1, workspaceId: "workspace" },
            },
            "server",
            intent,
            isCurrent,
          ),
        newChat: { ownerScope: "owner", threadId, begin },
        send: (intent) => send(threadId, intent),
      }),
      { initialProps },
    );
    const dispatch = vi.fn((...args: Parameters<typeof view.result.current.send>) =>
      view.result.current.send(...args),
    );
    const sendMessage = host(dispatch, source.signal).services.sendMessage!;
    return { view, source, origin, destination, gate, begin, send, dispatch, sendMessage, placed };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    authFetch.mockReset();
    authFetch.mockImplementation(async () =>
      Response.json({ preparationToken: "p".repeat(43) }),
    );
  });
  afterEach(() => vi.useRealTimers());

  it.each(["active", "new"] as const)(
    "acknowledges %s before the request timeout and sends once after a long reply",
    async (target) => {
      vi.useFakeTimers();
      const { view, source, destination, gate, begin, send, dispatch, sendMessage } = setup();
      const request = target === "active" ? params : targetNew;
      await expect(sendMessage(request)).resolves.toEqual({});
      expect(outcomes()).toEqual([]);
      expect(toast.info).toHaveBeenCalledExactlyOnceWith(
        "Your message will be sent after the current reply.",
        { duration: Infinity },
      );

      await act(async () => vi.advanceTimersByTimeAsync(61_000));
      view.rerender({ ...busy });
      expect(gate).not.toHaveBeenCalled();
      expect(authFetch).not.toHaveBeenCalled();
      expect(begin).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();

      await act(async () => view.rerender(ready));
      if (target === "new") {
        expect(begin).toHaveBeenCalledOnce();
        expect(authFetch).toHaveBeenCalledOnce();
        view.rerender({ ...ready, threadId: "new-thread", scope: "destination" });
        source.abort(); // Normal transfer can dispose the source App.
        await act(async () => destination.resolve("new-thread"));
      } else {
        expect(begin).not.toHaveBeenCalled();
        expect(authFetch).not.toHaveBeenCalled();
      }
      view.rerender({ ...(target === "new" ? { ...ready, threadId: "new-thread" } : ready) });
      expect(gate).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledExactlyOnceWith(
        target === "new" ? "new-thread" : "thread",
        expect.objectContaining({
          operationId: dispatch.mock.calls[0][0].operationId,
          sourceThreadId: "thread",
          params: request,
        }),
      );
      expect(toast.dismiss).toHaveBeenCalledExactlyOnceWith("waiting-toast");
      expect(outcomes()).toEqual([
        expect.objectContaining({ outcome: "success", error_code: "none" }),
      ]);
    },
  );

  it("keeps the original message and rejects a second send", async () => {
    const { view, send, sendMessage } = setup();
    await sendMessage(params);
    await expect(sendMessage(targetNew)).rejects.toThrow(
      "An App message is already queued for this chat.",
    );
    expect(toast.info).toHaveBeenCalledOnce();
    await act(async () => view.rerender(ready));
    expect(send).toHaveBeenCalledExactlyOnceWith(
      "thread",
      expect.objectContaining({ params }),
    );
  });

  it.each(["stop", "reply error", "source closed", "scope changed", "thread left"] as const)(
    "cancels before dispatch when %s",
    async (cause) => {
      const { view, source, origin, gate, begin, send, sendMessage } = setup();
      await sendMessage(targetNew);
      await act(async () => {
        switch (cause) {
          case "stop":
            view.result.current.cancelPending();
            break;
          case "reply error":
            view.rerender({ ...busy, reply: "interrupted" });
            break;
          case "source closed":
            source.abort();
            break;
          case "scope changed":
            view.rerender({ ...busy, scope: "other" });
            break;
          case "thread left":
            origin.mockReturnValue(false);
            break;
        }
      });
      await act(async () => view.rerender(ready));
      expect(gate).not.toHaveBeenCalled();
      expect(authFetch).not.toHaveBeenCalled();
      expect(begin).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(toast.dismiss).toHaveBeenCalledExactlyOnceWith("waiting-toast");
      expect(toast.info).toHaveBeenLastCalledWith("Your queued App message was canceled.");
      expect(outcomes()).toEqual([expect.objectContaining({ outcome: "cancelled" })]);
    },
  );

  it("refuses a send that fails admission and never puts it in the queue", async () => {
    const { view, send, sendMessage } = setup({ ...busy, blocked: true });
    await expect(sendMessage(params)).rejects.toThrow("The App message could not be sent");
    await act(async () => view.rerender(ready));
    expect(toast.info).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("runs existing checks at dispatch and reports the eventual refusal once", async () => {
    const { view, gate, begin, send, sendMessage } = setup();
    gate.mockResolvedValue(false);
    await sendMessage(targetNew);
    await act(async () => view.rerender(ready));
    expect(gate).toHaveBeenCalledOnce();
    expect(authFetch).not.toHaveBeenCalled();
    expect(begin).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("Couldn't send your queued App message. Try sending it again.");
    expect(outcomes()).toEqual([
      expect.objectContaining({ outcome: "failure", error_code: "refused" }),
    ]);
    expect(JSON.stringify(track.mock.calls)).not.toContain("PRIVATE");
  });

  it("lets current-chat drafts through the existing path even with a queued send", async () => {
    const { view, placed, begin, send, sendMessage } = setup();
    await sendMessage(params);
    const draft = (target: "active" | "new") => ({
      ...params,
      _meta: { "openai/message": { target, send: false } },
    });
    await act(async () => {
      await expect(sendMessage(draft("active"))).resolves.toEqual({});
      await expect(sendMessage(draft("new"))).rejects.toThrow(
        "The draft could not be added to the composer.",
      );
    });
    expect(placed).toHaveBeenCalledOnce();
    expect(begin).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledOnce();
    await act(async () => view.rerender(ready));
    expect(send).toHaveBeenCalledOnce();
  });
});
