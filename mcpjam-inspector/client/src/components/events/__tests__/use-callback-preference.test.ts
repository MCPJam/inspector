import { afterEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  httpsReceiverOf,
  savedHttpsReceiver,
  useCallbackForm,
  useCallbackPreference,
} from "../use-callback-preference";

const key = `mcpjam-events-callback:${JSON.stringify(["project", "Flights"])}`;
const custom = (baseUrl: string) => ({ kind: "custom", baseUrl }) as const;

describe("useCallbackPreference", () => {
  afterEach(() => window.localStorage.clear());

  it("moves the saved receiver when a new one is remembered", () => {
    window.localStorage.setItem(key, "https://tunnel.example.com/");
    const { result } = renderHook(() =>
      useCallbackPreference("project", "Flights"),
    );
    const saved = () => httpsReceiverOf(result.current.saved, "project");
    expect(saved()).toEqual(custom("https://tunnel.example.com/"));

    act(() => result.current.remember({ kind: "local" }));
    expect(result.current.saved.kind).toBe("local");
    expect(saved()).toBeUndefined();

    act(() => result.current.remember(custom("https://other.example.com/")));
    expect(saved()).toEqual(custom("https://other.example.com/"));

    act(() => result.current.remember({ kind: "hosted" }));
    expect(saved()).toEqual({ kind: "hosted" });
    expect(savedHttpsReceiver("project", "Flights")).toEqual({ kind: "hosted" });
  });

  it("keeps draft edits out of the saved receiver", () => {
    window.localStorage.setItem(key, "https://tunnel.example.com/");
    const { result } = renderHook(() =>
      useCallbackPreference("project", "Flights"),
    );
    act(() => result.current.setDraft({ kind: "custom", url: "http://" }));
    expect(httpsReceiverOf(result.current.saved, "project")).toEqual(
      custom("https://tunnel.example.com/"),
    );
  });
});

describe("useCallbackForm", () => {
  afterEach(() => window.localStorage.clear());

  it("starts on This machine, and an MCPJam URL needs no HTTP consent", () => {
    const { result, unmount } = renderHook(() =>
      useCallbackForm("project", "Flights"),
    );
    expect(result.current.receiver).toEqual({ kind: "local" });
    expect(result.current.fields.needsAcknowledgement).toBe(true);

    act(() => result.current.fields.setReceiverKind("hosted"));
    expect(result.current.receiver).toEqual({ kind: "hosted" });
    expect(result.current.fields.needsAcknowledgement).toBe(false);

    // The next subscription on this server starts from the same choice.
    unmount();
    const next = renderHook(() => useCallbackForm("project", "Flights"));
    expect(next.result.current.fields.receiverKind).toBe("hosted");
  });

  it("offers no MCPJam URL without a project to make it in", () => {
    window.localStorage.setItem(
      `mcpjam-events-callback:${JSON.stringify([null, "Flights"])}`,
      "hosted",
    );
    const { result } = renderHook(() => useCallbackForm(null, "Flights"));
    expect(result.current.fields.hostedAvailable).toBe(false);
    expect(result.current.receiver).toBeUndefined();
    expect(savedHttpsReceiver(null, "Flights")).toBeUndefined();
  });
});
