import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSavedClientSendGuard } from "../use-saved-client-send-guard";

describe("saved client send preparation", () => {
  it("refuses a delayed send even when configuration changes back", async () => {
    const { result, rerender } = renderHook(useSavedClientSendGuard, {
      initialProps: "client-a:prompt-one",
    });
    let release: () => void = () => { throw new Error("Missing preparation"); };
    const prepared = new Promise<void>((resolve) => { release = resolve; });
    const current = result.current.begin();
    const send = prepared.then(() => current());
    rerender("client-a:prompt-two");
    rerender("client-a:prompt-one");
    release();
    expect(await send).toBe(false);
    expect(() => result.current.assertCurrent()).toThrow("settings changed");
    expect(result.current.begin()()).toBe(true);
    expect(() => result.current.assertCurrent()).not.toThrow();
  });

  it("invalidates preparation on stop and removal", () => {
    const { result, unmount } = renderHook(() => useSavedClientSendGuard("a"));
    const stopped = result.current.begin();
    act(() => result.current.cancel());
    expect(stopped()).toBe(false);
    const removed = result.current.begin();
    unmount();
    expect(removed()).toBe(false);
    expect(() => result.current.assertCurrent()).toThrow("settings changed");
  });

  it("does not cancel a sibling or ordinary rerenders", () => {
    const a = renderHook(useSavedClientSendGuard, { initialProps: "a" });
    const b = renderHook(useSavedClientSendGuard, { initialProps: "b" });
    const aCurrent = a.result.current.begin();
    const bCurrent = b.result.current.begin();
    a.rerender("a");
    expect(aCurrent()).toBe(true);
    a.rerender("changed");
    expect(aCurrent()).toBe(false);
    expect(bCurrent()).toBe(true);
  });

  it("lets a reopened conversation continue but not a send prepared before", () => {
    const { result, rerender } = renderHook(
      ({ signature, conversation }) => useSavedClientSendGuard(signature, conversation),
      { initialProps: { signature: "a:chat-a", conversation: "chat-a" } },
    );
    const prepared = result.current.begin();
    rerender({ signature: "a:chat-b", conversation: "chat-b" });
    rerender({ signature: "a:chat-a", conversation: "chat-a" });
    expect(prepared()).toBe(false);
    expect(() => result.current.assertCurrent()).not.toThrow();
    rerender({ signature: "b:chat-a", conversation: "chat-a" });
    expect(() => result.current.assertCurrent()).toThrow("settings changed");
  });

  it("refuses a reopened conversation that comes back on a different client", () => {
    const { result, rerender } = renderHook(
      ({ signature, conversation }) => useSavedClientSendGuard(signature, conversation),
      { initialProps: { signature: "codex:chat-a", conversation: "chat-a" } },
    );
    result.current.begin();
    rerender({ signature: "codex:chat-b", conversation: "chat-b" });
    rerender({ signature: "opencode:chat-a", conversation: "chat-a" });
    expect(() => result.current.assertCurrent()).toThrow("settings changed");
  });
});
