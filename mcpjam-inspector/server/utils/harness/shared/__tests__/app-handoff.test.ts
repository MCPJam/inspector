import { afterEach, describe, expect, it, vi } from "vitest";
import { createNativeAppHandoff, NATIVE_APP_HANDOFF } from "../app-handoff.js";

describe.each(["Codex", "Copilot"])("%s App handoff", (client) => {
  afterEach(() => vi.useRealTimers());

  async function start() {
    vi.useFakeTimers();
    const stop = new AbortController();
    const yieldTurn = vi.fn();
    const handoff = createNativeAppHandoff(stop.signal, yieldTurn);
    const action = "host-action";
    const receipt = client === "Codex" ? "native-codex-item" : action;
    handoff.nativeToolStarted(receipt);
    const result = await handoff.runTool("widget_call_tool", action, async (unwrap) =>
      unwrap({ [NATIVE_APP_HANDOFF]: { queued: true, result: "acknowledged" } }),
    );
    expect(result).toBe("acknowledged");
    return { handoff, stop, yieldTurn, receipt, action };
  }

  it("waits for its own completion even during a held native turn", async () => {
    const { handoff, yieldTurn, receipt, action } = await start();
    handoff.nativeToolStarted("other");
    handoff.nativeToolCompleted("other");
    await vi.advanceTimersByTimeAsync(58_000);
    expect(yieldTurn).not.toHaveBeenCalled();
    handoff.nativeToolCompleted(receipt, action);
    handoff.nativeToolCompleted(receipt, action);
    expect(yieldTurn).toHaveBeenCalledTimes(1);
  });

  it("lets interleaved work finish and blocks a later host dispatch", async () => {
    const { handoff, yieldTurn, receipt, action } = await start();
    handoff.nativeToolStarted("interleaved");
    handoff.nativeToolCompleted(receipt, action);
    expect(yieldTurn).not.toHaveBeenCalled();
    const dispatch = vi.fn();
    await expect(handoff.runTool("widget_call_tool", "late", dispatch)).rejects.toThrow();
    expect(dispatch).not.toHaveBeenCalled();
    handoff.nativeToolCompleted("interleaved");
    expect(yieldTurn).toHaveBeenCalledTimes(1);
  });

  it("bounds the wait for an unsettled interleaved call", async () => {
    const { handoff, yieldTurn, receipt, action } = await start();
    handoff.nativeToolStarted("interleaved");
    handoff.nativeToolCompleted(receipt, action);
    await vi.advanceTimersByTimeAsync(999);
    expect(yieldTurn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(yieldTurn).toHaveBeenCalledTimes(1);
  });

  it.each(["completion", "Stop"])("cancels a scheduled yield on %s", async (terminal) => {
    const { handoff, stop, yieldTurn, receipt, action } = await start();
    handoff.nativeToolStarted("interleaved");
    handoff.nativeToolCompleted(receipt, action);
    if (terminal === "Stop") stop.abort();
    else handoff.close();
    await vi.advanceTimersByTimeAsync(58_000);
    expect(yieldTurn).not.toHaveBeenCalled();
  });
});
