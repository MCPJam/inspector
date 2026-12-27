import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalWebClientStatus } from "@/lib/web-accounts/local-sign-in";
import { localSendFailures } from "@/lib/web-accounts/local-send-gate";
import { useActiveChatSessionStore } from "@/stores/active-chat-session-store";
import { useWebClientSendGate } from "../use-web-client-send-gate";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  signIn: vi.fn(),
  show: vi.fn(),
  toast: { info: vi.fn(), error: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/lib/web-accounts/local-sign-in", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/web-accounts/local-sign-in")
  >()),
  readLocalWebClientStatus: mocks.read,
  signInLocalWebClient: mocks.signIn,
  showLocalWebClientSignIn: mocks.show,
}));

const status = (
  change: Partial<LocalWebClientStatus> = {},
): LocalWebClientStatus => ({
  signIn: "signed_in",
  browser: { state: "ready" },
  relay: "ready",
  ...change,
});

/** The sign-in window, open until the test closes it. */
function openWindow() {
  let close: (after: LocalWebClientStatus) => void = () => undefined;
  mocks.signIn.mockImplementationOnce(
    () => new Promise<LocalWebClientStatus>((resolve) => (close = resolve)),
  );
  return { close: (after: LocalWebClientStatus) => act(() => close(after)) };
}

function mount(props: { active?: boolean; chatSessionId?: string } = {}) {
  const send = vi.fn();
  const restore = vi.fn();
  const view = renderHook(
    ({ chatSessionId, active }) =>
      useWebClientSendGate({
        vendor: "claude",
        active,
        chatSessionId,
        send,
        restore,
      }),
    {
      initialProps: {
        chatSessionId: props.chatSessionId ?? "chat-1",
        active: props.active ?? true,
      },
    },
  );
  return { ...view, send, restore };
}

describe("useWebClientSendGate", () => {
  beforeEach(() => {
    mocks.read.mockResolvedValue(status({ signIn: "signed_out" }));
  });
  afterEach(() => vi.clearAllMocks());

  it("lets a prompt go at once when signed in and the relay is ready", async () => {
    mocks.read.mockResolvedValue(status());
    const { result, send } = mount();
    await expect(result.current.admit("hello")).resolves.toBe("send");
    expect(result.current.waiting).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("leaves a hosted Inspector's send alone", async () => {
    const { result } = mount({ active: false });
    await expect(result.current.admit("hello")).resolves.toBe("send");
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("holds a signed-out prompt, opens the window, and sends once signed in", async () => {
    const window = openWindow();
    const { result, send } = mount();
    let admission;
    await act(async () => {
      admission = await result.current.admit("hello");
    });
    expect(admission).toBe("held");
    await waitFor(() =>
      expect(result.current.waiting).toEqual({ phase: "signing_in" }),
    );
    expect(mocks.signIn).toHaveBeenCalledWith("claude");

    await window.close(status());
    await waitFor(() => expect(send).toHaveBeenCalledWith("hello"));
    expect(result.current.waiting).toBeNull();
  });

  it("returns the prompt with the reason when the window closed signed out", async () => {
    const window = openWindow();
    const { result, send, restore } = mount();
    await act(() => result.current.admit("hello"));
    await window.close(status({ signIn: "signed_out" }));
    await waitFor(() => expect(restore).toHaveBeenCalledWith("hello"));
    expect(result.current.notice).toBe(
      localSendFailures.closedWithoutSignIn("claude"),
    );
    expect(send).not.toHaveBeenCalled();
  });

  it("returns the prompt to the composer on cancel and sends nothing later", async () => {
    const window = openWindow();
    const { result, send, restore } = mount();
    await act(() => result.current.admit("hello"));
    act(() => result.current.cancel());
    expect(restore).toHaveBeenCalledWith("hello");
    expect(result.current.waiting).toBeNull();
    expect(result.current.notice).toBeNull();

    await window.close(status());
    await act(() => Promise.resolve());
    expect(send).not.toHaveBeenCalled();
  });

  it("raises the sign-in window on Show sign-in window", async () => {
    mocks.show.mockResolvedValue(null);
    const { result } = mount();
    act(() => result.current.showSignInWindow());
    expect(mocks.show).toHaveBeenCalledWith("claude");
  });

  it("never sends a prompt into another chat; it waits in its own chat", async () => {
    const window = openWindow();
    const { result, send, rerender } = mount();
    await act(() => result.current.admit("hello"));

    rerender({ chatSessionId: "chat-2", active: true });
    expect(result.current.waiting).toBeNull();
    await window.close(status());
    await act(() => Promise.resolve());
    expect(result.current.parked).toBeNull();
    expect(send).not.toHaveBeenCalled();

    rerender({ chatSessionId: "chat-1", active: true });
    expect(result.current.parked).toEqual({ kind: "send" });
    expect(send).not.toHaveBeenCalled();
    act(() => result.current.sendParked());
    expect(send).toHaveBeenCalledExactlyOnceWith("hello");
    expect(result.current.parked).toBeNull();
  });

  it("sends a prompt that settles while its chat is still open, unprompted", async () => {
    const window = openWindow();
    const { result, send, rerender } = mount();
    await act(() => result.current.admit("hello"));
    rerender({ chatSessionId: "chat-2", active: true });
    rerender({ chatSessionId: "chat-1", active: true });
    await window.close(status());
    await waitFor(() => expect(send).toHaveBeenCalledWith("hello"));
  });

  it("sends nothing once the person has left the Playground", async () => {
    const window = openWindow();
    const { result, send, restore } = mount();
    useActiveChatSessionStore.setState({ sessionId: "chat-1" });
    await act(() => result.current.admit("hello"));
    useActiveChatSessionStore.setState({ sessionId: null });
    await act(() => Promise.resolve());
    // Back in the same chat before the window closes: the composer was reset.
    useActiveChatSessionStore.setState({ sessionId: "chat-1" });
    await window.close(status());
    await act(() => Promise.resolve());
    expect(send).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
  });

  it("keeps a prompt waiting while the person switches chats", async () => {
    const window = openWindow();
    const { result, send } = mount();
    useActiveChatSessionStore.setState({ sessionId: "chat-1" });
    await act(() => result.current.admit("hello"));
    // As the Playground does it: the old chat clears, then the new one is set.
    useActiveChatSessionStore.setState({ sessionId: null });
    useActiveChatSessionStore.setState({ sessionId: "chat-2" });
    await act(() => Promise.resolve());
    await window.close(status());
    await waitFor(() => expect(send).toHaveBeenCalledWith("hello"));
  });

  it("refuses a second prompt while one waits in the chat", async () => {
    const window = openWindow();
    const { result } = mount();
    await act(() => result.current.admit("hello"));
    await expect(result.current.admit("again")).resolves.toBe("refused");
    expect(mocks.toast.info).toHaveBeenCalled();
    // One window per vendor: close it, or the next test would share it.
    await window.close(status());
  });

  it("keeps the prompt in the composer when the status can't be read", async () => {
    mocks.read.mockRejectedValue(
      new Error("Claude web and ChatGPT web are off for this Inspector."),
    );
    const { result } = mount();
    let admission;
    await act(async () => {
      admission = await result.current.admit("hello");
    });
    expect(admission).toBe("refused");
    expect(result.current.notice).toBe(
      "Claude web and ChatGPT web are off for this Inspector.",
    );
  });

  it("signs in first, then sends, after the site signed out mid-turn", async () => {
    const window = openWindow();
    const { result, send } = mount();
    act(() => result.current.signInAndSend("hello"));
    expect(result.current.waiting).toEqual({ phase: "signing_in" });
    expect(mocks.read).not.toHaveBeenCalled();
    await window.close(status());
    await waitFor(() => expect(send).toHaveBeenCalledWith("hello"));
  });
});
