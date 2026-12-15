import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const resumeSwarmRunMock = vi.fn();
vi.mock("@/lib/swarm-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/swarm-api")>()),
  resumeSwarmRun: (...args: unknown[]) => resumeSwarmRunMock(...args),
}));

import { LaunchJourneyRunError, LaunchSwarmRunError } from "@/lib/swarm-api";
import { useResumeSwarmLaunch } from "../use-resume-swarm-launch";

const refusal = (message: string, limitDialogRaised = false) =>
  new LaunchSwarmRunError(
    new LaunchJourneyRunError(403, message, limitDialogRaised),
  );

/** A resume the test answers by hand. */
function pending() {
  let settle: { resolve: () => void; reject: (reason: unknown) => void } = {
    resolve: () => {},
    reject: () => {},
  };
  resumeSwarmRunMock.mockReturnValueOnce(
    new Promise<void>((resolve, reject) => {
      settle = { resolve, reject };
    }),
  );
  return settle;
}

beforeEach(() => {
  resumeSwarmRunMock.mockReset();
});

describe("useResumeSwarmLaunch", () => {
  it("is busy from the click until the call answers, then idle with no error", async () => {
    const call = pending();
    const { result } = renderHook(() => useResumeSwarmLaunch("p", "sr_1"));
    expect(result.current.resuming).toBe(false);

    act(() => void result.current.resume());
    expect(result.current.resuming).toBe(true);
    expect(resumeSwarmRunMock).toHaveBeenCalledWith({
      projectId: "p",
      swarmRunId: "sr_1",
    });

    await act(async () => call.resolve());
    expect(result.current.resuming).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("sends one call for two clicks in a row, even before the busy state renders", async () => {
    const call = pending();
    const { result } = renderHook(() => useResumeSwarmLaunch("p", "sr_1"));

    act(() => {
      void result.current.resume();
      void result.current.resume();
    });
    expect(resumeSwarmRunMock).toHaveBeenCalledTimes(1);

    await act(async () => call.resolve());
    // Answered: the button is free to take another click.
    pending();
    act(() => void result.current.resume());
    expect(resumeSwarmRunMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the failure line until the next click, whatever the refusal said", async () => {
    const first = pending();
    const { result } = renderHook(() => useResumeSwarmLaunch("p", "sr_1"));

    act(() => void result.current.resume());
    await act(async () => first.reject(refusal("Not yours to resume.")));
    expect(result.current.error).toBe("Couldn't resume the launch. Try again.");
    expect(result.current.resuming).toBe(false);

    pending();
    act(() => void result.current.resume());
    expect(result.current.error).toBeNull();
  });

  it("says the same for an error that never reached the server", async () => {
    const call = pending();
    const { result } = renderHook(() => useResumeSwarmLaunch("p", "sr_1"));

    act(() => void result.current.resume());
    await act(async () => call.reject(new TypeError("Failed to fetch")));
    expect(result.current.error).toBe("Couldn't resume the launch. Try again.");
  });

  it("stays silent about a limit, which opened its own dialog", async () => {
    const call = pending();
    const { result } = renderHook(() => useResumeSwarmLaunch("p", "sr_1"));

    act(() => void result.current.resume());
    await act(async () => call.reject(refusal("Daily limit reached.", true)));
    expect(result.current.error).toBeNull();
    expect(result.current.resuming).toBe(false);
  });

  it("does nothing without a project or a launch to resume", () => {
    const { result } = renderHook(() => useResumeSwarmLaunch("p", null));
    act(() => void result.current.resume());
    expect(resumeSwarmRunMock).not.toHaveBeenCalled();
  });

  it("carries nothing over to another swarm run's page", async () => {
    const call = pending();
    const { result, rerender } = renderHook(
      ({ id }) => useResumeSwarmLaunch("p", id),
      { initialProps: { id: "sr_1" } },
    );
    act(() => void result.current.resume());
    await act(async () => call.reject(refusal("Not yours to resume.")));
    expect(result.current.error).toBe("Couldn't resume the launch. Try again.");

    rerender({ id: "sr_2" });
    await waitFor(() => expect(result.current.error).toBeNull());
    expect(result.current.resuming).toBe(false);
  });

  it("drops an answer that arrives after the page moved to another swarm run", async () => {
    const late = pending();
    const { result, rerender } = renderHook(
      ({ id }) => useResumeSwarmLaunch("p", id),
      { initialProps: { id: "sr_1" } },
    );
    act(() => void result.current.resume());
    rerender({ id: "sr_2" });
    await act(async () => late.reject(refusal("Too late.")));
    expect(result.current.error).toBeNull();
    expect(result.current.resuming).toBe(false);
  });
});
