import { checkProperty } from "@mcpjam/testing/property";
import { act, renderHook } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ track: vi.fn() }));

vi.mock("../analytics", () => ({ track: state.track }));

import {
  resetStartupTrackingForTests,
  useStartupTracking,
} from "../startup-tracking";
import type { StartupStatus } from "../startup-status";
import { STRICT_COUNT_MAX } from "@/shared/posthog-project";

const waiting: StartupStatus = {
  escalated: false,
  stage: "app_load/auth_pending",
  failureKind: null,
  refusalReason: null,
  retrying: false,
};

const strict = ({ children }: { children: ReactNode }) => (
  <StrictMode>{children}</StrictMode>
);

const sent = (event: string) =>
  state.track.mock.calls.filter(([name]) => name === event);

describe("useStartupTracking", () => {
  beforeEach(() => {
    resetStartupTrackingForTests();
    vi.useFakeTimers();
    vi.spyOn(performance, "now").mockReturnValue(21_400);
  });
  afterEach(() => {
    state.track.mockReset();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("waits a task before counting the launch, so PostHog has initialized", () => {
    renderHook(() => useStartupTracking(waiting, false));
    // PostHogProvider initializes in its own effect, after this child's.
    expect(sent("app_startup_started")).toHaveLength(0);
    act(() => vi.runAllTimers());
    expect(sent("app_startup_started")).toHaveLength(1);
  });

  it("counts a launch once, even when StrictMode mounts it twice", () => {
    renderHook(() => useStartupTracking(waiting, false), { wrapper: strict });
    act(() => vi.runAllTimers());
    expect(sent("app_startup_started")).toEqual([
      ["app_startup_started", { location: "app" }],
    ]);
  });

  it("reports a block from a failure once, with its stage", () => {
    const { rerender } = renderHook(
      (status: StartupStatus) => useStartupTracking(status, false),
      { initialProps: waiting },
    );
    const failed: StartupStatus = {
      ...waiting,
      escalated: true,
      stage: "app_load/session_refresh_failed",
      failureKind: "transient",
    };
    rerender(failed);
    rerender({ ...failed, retrying: true });
    act(() => vi.runAllTimers());
    expect(sent("app_startup_blocked")).toEqual([
      [
        "app_startup_blocked",
        {
          location: "app",
          stage: "app_load/session_refresh_failed",
          trigger: "failure",
          elapsed_ms: 21_400,
        },
      ],
    ]);
  });

  it.each(["manual", "transient"] as const)(
    "orders early guest %s blocks and recovery after init",
    (kind) => {
      const { rerender } = renderHook(
        (ready: boolean) =>
          useStartupTracking(
            ready
              ? waiting
              : {
                  ...waiting,
                  escalated: true,
                  stage: "app_load/guest_session_failed",
                  failureKind: kind,
                },
            ready,
          ),
        { initialProps: false, wrapper: strict },
      );
      rerender(true);
      expect(state.track).not.toHaveBeenCalled();
      act(() => vi.runAllTimers());
      expect(
        state.track.mock.calls.map(([name, props]) => [
          name,
          props.guest_failure,
        ]),
      ).toEqual([
        ["app_startup_started", undefined],
        ["app_startup_blocked", kind],
        ["app_startup_recovered", kind],
      ]);
    },
  );

  it("names the deadline when nothing failed", () => {
    renderHook(() =>
      useStartupTracking(
        {
          ...waiting,
          escalated: true,
          stage: "app_load/user_setup_pending",
        },
        false,
      ),
    );
    act(() => vi.runAllTimers());
    expect(sent("app_startup_blocked")[0]![1]).toMatchObject({
      trigger: "deadline",
      stage: "app_load/user_setup_pending",
    });
  });

  it("sends no block for a launch that never escalates", () => {
    renderHook(() => useStartupTracking(waiting, false));
    act(() => vi.runAllTimers());
    expect(sent("app_startup_blocked")).toHaveLength(0);
  });

  it("does not count a failure after the app was usable as a blocked launch", () => {
    const { rerender } = renderHook(
      ({ status, ready }: { status: StartupStatus; ready: boolean }) =>
        useStartupTracking(status, ready),
      { initialProps: { status: waiting, ready: true } },
    );
    rerender({
      status: {
        ...waiting,
        escalated: true,
        stage: "app_load/session_refresh_failed",
        failureKind: "transient",
      },
      ready: false,
    });
    act(() => vi.runAllTimers());
    expect(sent("app_startup_blocked")).toHaveLength(0);
  });

  it("keeps elapsed_ms within what the strict relay accepts", () => {
    vi.spyOn(performance, "now").mockReturnValue(STRICT_COUNT_MAX * 2);
    renderHook(() =>
      useStartupTracking({ ...waiting, escalated: true }, false),
    );
    act(() => vi.runAllTimers());
    expect(sent("app_startup_blocked")[0]![1]).toMatchObject({
      elapsed_ms: STRICT_COUNT_MAX,
    });
  });
  it("reports the original block once when setup eventually finishes", () => {
    const { rerender } = renderHook(
      ({ status, ready }: { status: StartupStatus; ready: boolean }) =>
        useStartupTracking(status, ready),
      {
        initialProps: { status: { ...waiting, escalated: true }, ready: false },
        wrapper: strict,
      },
    );
    rerender({
      status: {
        ...waiting,
        escalated: true,
        stage: "app_load/user_setup_pending",
        retrying: true,
      },
      ready: false,
    });
    vi.spyOn(performance, "now").mockReturnValue(32_500);
    rerender({ status: waiting, ready: true });
    act(() => vi.runAllTimers());
    expect(sent("app_startup_recovered")).toEqual([
      [
        "app_startup_recovered",
        {
          location: "app",
          stage: "app_load/auth_pending",
          trigger: "deadline",
          elapsed_ms: 32_500,
        },
      ],
    ]);
  });

  it("only reports a recovery when the first ready follows a block", async () => {
    const { cases, saw } = await checkProperty(
      (draw) => {
        const choices = ["wait", "block", "ready"] as const;
        const steps = [
          draw.pick(choices),
          draw.pick(choices),
          draw.pick(choices),
          draw.pick(choices),
        ];
        resetStartupTrackingForTests();
        state.track.mockClear();
        const { rerender, unmount } = renderHook(
          (step: string) =>
            useStartupTracking(
              {
                ...waiting,
                escalated: step === "block",
                failureKind: "transient",
                stage: "app_load/session_refresh_failed",
              },
              step === "ready",
            ),
          { initialProps: "wait", wrapper: strict },
        );
        try {
          for (const step of steps) rerender(step);
          act(() => vi.runAllTimers());
          const ready = steps.indexOf("ready");
          const blocked = steps.indexOf("block");
          const recovered = blocked >= 0 && blocked < ready;
          const direct = ready >= 0 && !recovered;
          draw.saw(direct ? "direct" : "notDirect");
          expect(sent("app_startup_ready")).toEqual(
            direct
              ? [["app_startup_ready", { location: "app", elapsed_ms: 21_400 }]]
              : [],
          );
          draw.saw(recovered ? "recovered" : "unrecovered");
          expect(sent("app_startup_recovered")).toEqual(
            recovered
              ? [
                  [
                    "app_startup_recovered",
                    {
                      location: "app",
                      stage: "app_load/session_refresh_failed",
                      trigger: "failure",
                      elapsed_ms: 21_400,
                    },
                  ],
                ]
              : [],
          );
        } finally {
          unmount();
        }
      },
      { everyCase: true, maxCases: 81 },
    );
    expect(cases).toBe(81);
    expect(saw).toEqual({
      recovered: 25,
      unrecovered: 56,
      direct: 40,
      notDirect: 41,
    });
  });
});
