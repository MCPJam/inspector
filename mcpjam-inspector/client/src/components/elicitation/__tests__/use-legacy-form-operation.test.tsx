import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock("../form-files", () => ({ checkPluginFormDestination: state.check }));
import { useLegacyFormOperation } from "../use-legacy-form-operation";

const request = () =>
  ({
    rendezvousId: "rendezvous",
    serverId: "server",
    pluginFormSourceToken: "a".repeat(43),
    expiresAt: Date.now() + 60000,
  }) as never;

describe("useLegacyFormOperation", () => {
  beforeEach(() => {
    state.check.mockReset();
  });

  it("names a chat form's tool call", async () => {
    state.check.mockResolvedValue({ toolCallId: "call-1" });
    const { result } = renderHook(() =>
      useLegacyFormOperation("project", "workspace", request()),
    );
    await expect(result.current.resolveTarget()).resolves.toEqual({
      toolCallId: "call-1",
    });
    expect(result.current.operation).toBeUndefined();
  });

  it("looks again when the first lookup failed", async () => {
    state.check
      .mockRejectedValueOnce(new Error("503"))
      .mockResolvedValueOnce({ toolCallId: "call-1" });
    const { result } = renderHook(() =>
      useLegacyFormOperation("project", "workspace", request()),
    );
    await waitFor(() => expect(state.check).toHaveBeenCalledOnce());
    await expect(result.current.resolveTarget()).resolves.toEqual({
      toolCallId: "call-1",
    });
    expect(state.check).toHaveBeenCalledTimes(2);
  });

  it("rejects when the lookup keeps failing, instead of sending untracked", async () => {
    const outage = new Error("503");
    state.check.mockRejectedValue(outage);
    const { result } = renderHook(() =>
      useLegacyFormOperation("project", "workspace", request()),
    );
    await expect(result.current.resolveTarget()).rejects.toBe(outage);
  });
});
