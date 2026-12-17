import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const cloudState = vi.hoisted(() => ({
  ephemeralAvailable: true as boolean | undefined,
}));
vi.mock("@/hooks/useProjectComputer", () => ({
  useEphemeralCloudAvailable: () => cloudState.ephemeralAvailable,
}));

import { RunDetailPlaygroundActions } from "../run-detail-playground-actions";
import type { EvalSuite, EvalSuiteRun } from "../types";

const suite: EvalSuite = {
  _id: "suite-1",
  createdBy: "u1",
  name: "S",
  description: "",
  configRevision: "1",
  environment: { servers: ["srv"] },
  createdAt: 1,
  updatedAt: 1,
  source: "sdk",
};

const baseRun = {
  _id: "run-1",
  suiteId: suite._id,
  createdBy: "u1",
  runNumber: 1,
  configRevision: "1",
  configSnapshot: {
    tests: [] as [],
    environment: { servers: ["srv"] as string[] },
  },
  status: "completed" as const,
  summary: { passed: 1, failed: 0, total: 1, passRate: 1 },
  createdAt: 1,
  completedAt: 2,
  passCriteria: { minimumPassRate: 100 },
  hasServerReplayConfig: true,
} satisfies EvalSuiteRun;

describe("RunDetailPlaygroundActions", () => {
  beforeEach(() => {
    cloudState.ephemeralAvailable = true;
  });

  it("calls onReplayRun when replay is available", async () => {
    const user = userEvent.setup();
    const onReplayRun = vi.fn();
    render(
      <RunDetailPlaygroundActions
        suite={suite}
        selectedRun={baseRun}
        readOnlyConfig
        onReplayRun={onReplayRun}
        onRerun={vi.fn()}
        onCancelRun={vi.fn()}
        rerunningSuiteId={null}
        replayingRunId={null}
        cancellingRunId={null}
        hasServersConfigured
        missingServers={[]}
      />,
    );
    await user.click(screen.getByRole("button", { name: /replay this run/i }));
    expect(onReplayRun).toHaveBeenCalledWith(suite, baseRun);
  });

  it("blocks replay AND rerun when a runsDisabledReason is supplied", () => {
    // A replay provisions from the run's frozen image pin just like a rerun —
    // an external block (billing, unreachable cloud sandboxes) covers both.
    render(
      <RunDetailPlaygroundActions
        suite={suite}
        selectedRun={baseRun}
        readOnlyConfig
        onReplayRun={vi.fn()}
        onRerun={vi.fn()}
        onCancelRun={vi.fn()}
        rerunningSuiteId={null}
        replayingRunId={null}
        cancellingRunId={null}
        hasServersConfigured
        missingServers={[]}
        runsDisabledReason="This suite pins a sandbox image, but this inspector can't run MCPJam cloud sandboxes."
      />,
    );
    expect(
      screen.getByRole("button", { name: /replay this run/i }),
    ).toBeDisabled();
  });

  it("blocks replay from the RUN's frozen snapshot pin, even when the live suite no longer pins", () => {
    // The externally-derived reason reflects live suite/environment state; a
    // historical run's snapshot pin outlives clearing the live pin, and its
    // replay still provisions from that frozen image.
    cloudState.ephemeralAvailable = false;
    render(
      <RunDetailPlaygroundActions
        suite={suite}
        selectedRun={{
          ...baseRun,
          configSnapshot: {
            tests: [],
            environment: {
              servers: ["srv"],
              computerEnvironmentId: "img-frozen",
            },
          },
        }}
        readOnlyConfig
        onReplayRun={vi.fn()}
        onRerun={vi.fn()}
        onCancelRun={vi.fn()}
        rerunningSuiteId={null}
        replayingRunId={null}
        cancellingRunId={null}
        hasServersConfigured
        missingServers={[]}
      />,
    );
    expect(
      screen.getByRole("button", { name: /replay this run/i }),
    ).toBeDisabled();
  });

  it("blocks replay of a run whose frozen scripts need sandboxes this inspector can't start", () => {
    // The replay runs the run's own scripts, whatever the suite holds now.
    cloudState.ephemeralAvailable = false;
    const onReplayRun = vi.fn();
    render(
      <RunDetailPlaygroundActions
        suite={suite}
        selectedRun={{
          ...baseRun,
          configSnapshot: {
            ...baseRun.configSnapshot,
            scripts: { runSetup: "seed" },
          },
        }}
        readOnlyConfig
        onReplayRun={onReplayRun}
        onRerun={vi.fn()}
        onCancelRun={vi.fn()}
        rerunningSuiteId={null}
        replayingRunId={null}
        cancellingRunId={null}
        hasServersConfigured
        missingServers={[]}
      />,
    );
    expect(
      screen.getByRole("button", { name: /replay this run/i }),
    ).toBeDisabled();
  });

  it("lets a replay past what only a new run of the suite needs", () => {
    // The suite now has scripts this inspector can't run. This run's frozen
    // config has none, so its replay needs no sandbox.
    cloudState.ephemeralAvailable = false;
    const suiteRefusal =
      "This suite has a Before the run script, but this inspector can't run MCPJam cloud sandboxes. Run it on MCPJam instead.";
    const props = {
      suite,
      selectedRun: baseRun,
      readOnlyConfig: true,
      onReplayRun: vi.fn(),
      onRerun: vi.fn(),
      onCancelRun: vi.fn(),
      rerunningSuiteId: null,
      replayingRunId: null,
      cancellingRunId: null,
      hasServersConfigured: true,
      missingServers: [] as string[],
    };
    const { rerender } = render(
      <RunDetailPlaygroundActions
        {...props}
        runsDisabledReason={suiteRefusal}
        replayDisabledReason={null}
      />,
    );
    expect(
      screen.getByRole("button", { name: /replay this run/i }),
    ).toBeEnabled();
    // A block every run shares, billing or a pinned image, still stops it.
    rerender(
      <RunDetailPlaygroundActions
        {...props}
        runsDisabledReason={suiteRefusal}
        replayDisabledReason="Out of MCPJam credits"
      />,
    );
    expect(
      screen.getByRole("button", { name: /replay this run/i }),
    ).toBeDisabled();
  });

  it("keeps a rerun behind the suite's own sandbox needs", () => {
    cloudState.ephemeralAvailable = false;
    render(
      <RunDetailPlaygroundActions
        suite={suite}
        selectedRun={{ ...baseRun, hasServerReplayConfig: false }}
        onReplayRun={vi.fn()}
        onRerun={vi.fn()}
        onCancelRun={vi.fn()}
        rerunningSuiteId={null}
        replayingRunId={null}
        cancellingRunId={null}
        hasServersConfigured
        missingServers={[]}
        runsDisabledReason="This suite has a Before the run script, but this inspector can't run MCPJam cloud sandboxes. Run it on MCPJam instead."
        replayDisabledReason={null}
      />,
    );
    expect(screen.getByRole("button", { name: /rerun/i })).toBeDisabled();
  });

  it("allows that replay once cloud sandboxes are available", () => {
    render(
      <RunDetailPlaygroundActions
        suite={suite}
        selectedRun={{
          ...baseRun,
          configSnapshot: {
            ...baseRun.configSnapshot,
            scripts: { runSetup: "seed" },
          },
        }}
        readOnlyConfig
        onReplayRun={vi.fn()}
        onRerun={vi.fn()}
        onCancelRun={vi.fn()}
        rerunningSuiteId={null}
        replayingRunId={null}
        cancellingRunId={null}
        hasServersConfigured
        missingServers={[]}
      />,
    );
    expect(
      screen.getByRole("button", { name: /replay this run/i }),
    ).toBeEnabled();
  });
});
