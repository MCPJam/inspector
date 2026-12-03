import { describe, expect, it, vi } from "vitest";
import {
  createToolDispatchGate,
  currentToolDispatchAbortSignal,
  currentToolDispatchScope,
} from "../tool-dispatch-authorization.js";

describe("tool dispatch authorization gate", () => {
  it("allows independent authorized tools to overlap", async () => {
    const authorize = vi.fn(async () => undefined);
    const gate = createToolDispatchGate(authorize)!;
    let startedCount = 0;
    let resolveBothStarted!: () => void;
    const bothStarted = new Promise<void>((resolve) => {
      resolveBothStarted = resolve;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const dispatch = vi.fn(async () => {
      startedCount += 1;
      if (startedCount === 2) resolveBothStarted();
      await held;
    });

    const first = gate.run(dispatch);
    const second = gate.run(dispatch);
    await bothStarted;

    expect(authorize).toHaveBeenCalledTimes(2);
    expect(dispatch).toHaveBeenCalledTimes(2);
    release();
    await Promise.all([first, second]);
  });

  it("blocks a sequential dispatch begun after revocation during a held tool", async () => {
    let revoked = false;
    const authorize = vi.fn(async () => {
      if (revoked) throw new Error("revoked");
    });
    const gate = createToolDispatchGate(authorize)!;
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const firstDispatch = vi.fn(async () => {
      signalStarted();
      await held;
    });
    const secondDispatch = vi.fn();

    const first = gate.run(firstDispatch);
    await started;
    revoked = true;
    release();
    await first;

    await expect(gate.run(secondDispatch)).rejects.toThrow("revoked");
    expect(firstDispatch).toHaveBeenCalledOnce();
    expect(secondDispatch).not.toHaveBeenCalled();
  });

  it("keeps the exact scope through an asynchronous tool dispatch", async () => {
    const scope = { runId: "run-1", iterationId: "iteration-2" };
    const controller = new AbortController();
    const gate = createToolDispatchGate(async () => {}, scope, controller.signal)!;
    const observed = await gate.run(async () => {
      await Promise.resolve();
      return {
        scope: currentToolDispatchScope(),
        abortSignal: currentToolDispatchAbortSignal(),
      };
    });

    expect(observed).toEqual({ scope, abortSignal: controller.signal });
  });

  it("stops a dispatch when the turn aborts during authorization", async () => {
    const controller = new AbortController();
    const reason = new Error("iteration timed out");
    let startAuthorization!: () => void;
    const authorizationStarted = new Promise<void>((resolve) => {
      startAuthorization = resolve;
    });
    let releaseAuthorization!: () => void;
    const authorize = vi.fn(() => new Promise<void>((resolve) => {
      releaseAuthorization = resolve;
      startAuthorization();
    }));
    const dispatch = vi.fn();
    const gate = createToolDispatchGate(
      authorize,
      { runId: "run-1", iterationId: "iteration-1" },
      controller.signal,
    )!;
    const pending = gate.run(dispatch);

    await authorizationStarted;
    controller.abort(reason);
    releaseAuthorization();

    await expect(pending).rejects.toBe(reason);
    expect(dispatch).not.toHaveBeenCalled();
  });
});
