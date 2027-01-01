import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SwarmRunLaunch } from "@/lib/swarm-run-view";
import {
  launchNoticeShown,
  SwarmLaunchNotice,
  type SwarmLaunchNoticeProps,
} from "../swarm-launch-notice";

/** Nov 28, 2026, 16:00 UTC: the clock the retry time is read against. */
const NOW = Date.UTC(2026, 10, 28, 16, 0);
const HOUR = 3_600_000;

/** `started` of 10 goals started; the rest did not. */
function launchOf(
  overrides: Partial<SwarmRunLaunch> = {},
  started = 4,
): SwarmRunLaunch {
  return {
    swarmRunId: "sr_1",
    swarmId: null,
    sourceSwarmRunId: null,
    state: "stopped",
    createdAt: NOW - 40 * 60_000,
    goals: Array.from({ length: 10 }, (_, index) => ({
      goalId: `goal-${index}`,
      launchKey: `k-${index}`,
      status: index < started ? ("started" as const) : ("not_started" as const),
    })),
    canResume: true,
    ...overrides,
  };
}

function renderNotice(props: Partial<SwarmLaunchNoticeProps> = {}) {
  const onResume = vi.fn();
  render(
    <SwarmLaunchNotice
      launch={launchOf()}
      onResume={onResume}
      resuming={false}
      resumeError={null}
      now={NOW}
      {...props}
    />,
  );
  return { onResume };
}

const text = () => screen.getByTestId("swarm-launch-notice").textContent;
const button = () => screen.queryByRole("button", { name: "Resume launch" });

describe("SwarmLaunchNotice", () => {
  it("says an interrupted launch's count and reason, with Resume launch", () => {
    const { onResume } = renderNotice({
      launch: launchOf({ state: "interrupted" }),
    });
    expect(text()).toContain("6 of 10 goals did not start");
    expect(text()).toContain(
      "MCPJam's server stopped responding while launching this swarm run.",
    );
    fireEvent.click(button()!);
    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it("says a member's stop, in its own words", () => {
    renderNotice({
      launch: launchOf({
        stopReason: {
          code: "STOPPED_BY_USER",
          message: "Whatever the server called it.",
        },
      }),
    });
    expect(text()).toContain(
      "A project member stopped this launch. Resume it to start the rest.",
    );
    expect(text()).not.toContain("Whatever the server called it.");
    expect(button()).not.toBeNull();
  });

  it("says a usage limit, when the launch can resume, and keeps Resume enabled before then", () => {
    renderNotice({
      launch: launchOf({
        stopReason: {
          status: 402,
          message: 'Limit "journeyRunsPerDay" reached on the free plan.',
        },
        retryAfterAt: NOW + 8 * HOUR,
      }),
    });
    expect(text()).toContain("A usage limit stopped this launch.");
    expect(text()).toMatch(/This launch can resume in about 8 hours, after .*\d/);
    expect(text()).not.toContain("journeyRunsPerDay");
    expect(button()!.hasAttribute("disabled")).toBe(false);
  });

  it("adds the date to a retry time that is not today", () => {
    renderNotice({
      launch: launchOf({
        stopReason: { status: 402, message: "Limit reached." },
        retryAfterAt: NOW + 72 * HOUR,
      }),
    });
    expect(text()).toMatch(/can resume in about 3 days, after [A-Z][a-z]{2} \d+, /);
  });

  it("says what to do for a usage limit with no retry time, or one that has passed", () => {
    for (const retryAfterAt of [undefined, NOW - HOUR]) {
      const view = render(
        <SwarmLaunchNotice
          launch={launchOf({
            stopReason: { status: 402, message: "Limit reached." },
            retryAfterAt,
          })}
          onResume={vi.fn()}
          resuming={false}
          resumeError={null}
          now={NOW}
        />,
      );
      expect(view.container.textContent).toContain(
        "A usage limit stopped this launch. Resume it once the limit lifts.",
      );
      view.unmount();
    }
  });

  it("recognizes an account limit by its code or its sentence", () => {
    renderNotice({
      launch: launchOf({
        stopReason: {
          status: 429,
          code: "user_rate_limit",
          message: "Daily MCPJam model limit reached. Use BYOK or try again tomorrow.",
        },
      }),
    });
    expect(text()).toContain("A usage limit stopped this launch.");
  });

  it("says an expired sign-in, in its own words", () => {
    renderNotice({
      launch: launchOf({
        stopReason: {
          status: 401,
          code: "AUTH_EXPIRED",
          message: "Launch it again to start the rest.",
        },
      }),
    });
    expect(text()).toContain(
      "The sign-in this launch used expired before every goal started. Resume it to start the rest.",
    );
    expect(text()).not.toContain("Launch it again");
  });

  it("says a restarting server, by its code or the sentence it leaves", () => {
    for (const stopReason of [
      { status: 429, code: "SERVER_DRAINING", message: "x" },
      {
        status: 429,
        code: "RATE_LIMITED",
        message: "This server is restarting. Try again in a few seconds.",
      },
    ]) {
      const view = render(
        <SwarmLaunchNotice
          launch={launchOf({ stopReason })}
          onResume={vi.fn()}
          resuming={false}
          resumeError={null}
          now={NOW}
        />,
      );
      expect(view.container.textContent).toContain(
        "MCPJam's server was restarting. Resume the launch to start the rest.",
      );
      view.unmount();
    }
  });

  it("explains a funding change and offers no button, for the launcher too", () => {
    renderNotice({
      launch: launchOf({
        stopReason: {
          status: 409,
          code: "swarm_funding_changed",
          message: "Sponsored conversations changed while you were reviewing.",
        },
      }),
    });
    expect(text()).toContain("6 of 10 goals did not start");
    expect(text()).toContain(
      "Sponsored conversations changed during this launch. Review the split in New swarm before launching the rest.",
    );
    expect(button()).toBeNull();
    expect(text()).not.toContain("Only the person who started");
  });

  it("shows another refusal's message as it is, since it was written to be shown", () => {
    renderNotice({
      launch: launchOf({
        stopReason: {
          status: 403,
          message: "This organization's policy does not allow this model.",
        },
      }),
    });
    expect(text()).toContain("This organization's policy does not allow this model.");
  });

  it("tells a viewer who did not start the launch who can resume it, with no button", () => {
    renderNotice({ launch: launchOf({ canResume: false }) });
    expect(text()).toContain("6 of 10 goals did not start");
    expect(text()).toContain(
      "Only the person who started this launch can resume it.",
    );
    expect(button()).toBeNull();
  });

  it("does not tell a viewer who cannot resume to resume, whatever stopped the launch", () => {
    const stops = [
      { code: "STOPPED_BY_USER", status: 200, message: "A member stopped it." },
      { code: "AUTH_EXPIRED", status: 401, message: "Expired." },
      { code: "SERVER_DRAINING", status: 429, message: "Restarting." },
      { status: 402, message: "Out of credits." },
    ];
    for (const stopReason of stops) {
      const { unmount } = render(
        <SwarmLaunchNotice
          launch={launchOf({ canResume: false, stopReason })}
          onResume={vi.fn()}
          resuming={false}
          resumeError={null}
          now={NOW}
        />,
      );
      expect(text()).toContain(
        "Only the person who started this launch can resume it.",
      );
      expect(text()).not.toMatch(/Resume (it|the launch)/);
      unmount();
    }
    renderNotice({
      launch: launchOf({
        canResume: false,
        stopReason: { code: "STOPPED_BY_USER", status: 200, message: "x" },
      }),
    });
    expect(text()).toContain("A project member stopped this launch.");
  });

  it("keeps the button busy and disabled while the resume is in flight", () => {
    const { onResume } = renderNotice({ resuming: true });
    expect(button()!.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button()!);
    expect(onResume).not.toHaveBeenCalled();
  });

  it("shows the failure line it is given under the reason, and keeps Resume available", () => {
    renderNotice({ resumeError: "Couldn't resume the launch. Try again." });
    expect(screen.getByRole("alert").textContent).toBe(
      "Couldn't resume the launch. Try again.",
    );
    expect(button()!.hasAttribute("disabled")).toBe(false);
  });

  it("shows no failure line when the last resume did not fail", () => {
    renderNotice({ resumeError: null });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says goal, not goals, for one", () => {
    renderNotice({
      launch: {
        ...launchOf(),
        goals: [{ goalId: "g", launchKey: "k", status: "not_started" }],
      },
    });
    expect(text()).toContain("1 of 1 goal did not start");
  });

  it("shows nothing while the launch is launching, or ended with nothing unstarted", () => {
    for (const launch of [
      launchOf({ state: "launching" }),
      launchOf({ state: "launched" }, 10),
      launchOf({ state: "partial" }),
      launchOf({ state: "failed" }),
      launchOf({ state: "stopped" }, 10),
      null,
      undefined,
    ]) {
      const view = render(
        <SwarmLaunchNotice
          launch={launch}
          onResume={vi.fn()}
          resuming={false}
          resumeError={null}
          now={NOW}
        />,
      );
      expect(view.container.textContent).toBe("");
      view.unmount();
    }
  });
});

describe("launchNoticeShown", () => {
  it("is stopped or interrupted, with a goal left not started", () => {
    expect(launchNoticeShown(launchOf({ state: "stopped" }))).toBe(true);
    expect(launchNoticeShown(launchOf({ state: "interrupted" }))).toBe(true);
    expect(launchNoticeShown(launchOf({ state: "partial" }))).toBe(false);
    expect(launchNoticeShown(launchOf({ state: "stopped" }, 10))).toBe(false);
  });
});
