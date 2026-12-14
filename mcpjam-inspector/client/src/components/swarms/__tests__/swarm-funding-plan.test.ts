import { describe, expect, it } from "vitest";
import type { SwarmFundingPreview } from "@/lib/swarm-api";
import type { LaunchTarget } from "@/components/swarms/new-swarm-confirm-step";
import {
  alsoFailedNotice,
  fundingChangedNotice,
  fundingPreviewRuns,
  fundingReviewNotice,
  fundingSplitOf,
  fundingStoppedNotice,
  launchOutOfCreditsReason,
  launchRunOverrides,
  withChosenIterations,
} from "../swarm-funding-plan";

const target = (overrides: Partial<LaunchTarget> = {}): LaunchTarget => ({
  journeyId: "j1",
  label: "Ana",
  personaId: "p1",
  personaName: "Ana",
  personaRole: "Ops",
  ...overrides,
});

const preview = (
  overrides: Partial<SwarmFundingPreview> = {},
): SwarmFundingPreview => ({
  supported: true,
  remaining: 500,
  granted: 500,
  runs: [{ sponsored: 5, credits: 10, total: 15, targets: [] }],
  ...overrides,
});

describe("launch overrides and preview runs", () => {
  it("send nothing for a just-created goal, which is born with both", () => {
    expect(launchRunOverrides(target(), ["env-1"])).toEqual({});
  });

  it("send the selection only when a reused goal's stored fan-out differs, and its chosen iterations", () => {
    expect(
      launchRunOverrides(
        target({ environmentIds: ["env-1"], sessionsPerTarget: 3 }),
        ["env-1"],
      ),
    ).toEqual({ sessionsPerTarget: 3 });
    expect(
      launchRunOverrides(
        target({ environmentIds: null, sessionsPerTarget: 2 }),
        ["env-1", "env-2"],
      ),
    ).toEqual({ environmentIds: ["env-1", "env-2"], sessionsPerTarget: 2 });
  });

  it("ask the preview about exactly the runs a launch sends, in order", () => {
    expect(
      fundingPreviewRuns(
        [
          target({
            journeyId: "a",
            environmentIds: null,
            sessionsPerTarget: 2,
          }),
          target({ journeyId: "b" }),
        ],
        ["env-1"],
      ),
    ).toEqual([
      {
        journeyRefId: "a",
        kind: "swarm",
        environmentIds: ["env-1"],
        sessionsPerTarget: 2,
      },
      { journeyRefId: "b", kind: "swarm" },
    ]);
  });

  // The launch sends `kind: "swarm"` for every run it creates (a wave id makes it
  // one). Asked without a kind, the backend resolves it from the session count:
  // a goal with one conversation and no swarm of its own previews as user
  // testing, which is never sponsored, then launches as a swarm and is refused
  // for the split it was shown.
  it("ask as the swarm the launch creates, so a one-conversation goal previews what it will launch", () => {
    const [run] = fundingPreviewRuns(
      [target({ journeyId: "solo", sessionsPerTarget: 1 })],
      null,
    );
    expect(run).toMatchObject({ journeyRefId: "solo", kind: "swarm" });
  });
});

// Goals created by a first launch attempt are frozen, but Confirm stays editable.
// The counter's value now is measured against what the target already carries,
// and the persisted target itself is never changed, so moving a counter and then
// moving it back sends nothing.
describe("withChosenIterations", () => {
  const created = (overrides: Partial<LaunchTarget> = {}) =>
    target({
      journeyId: "j-new",
      iterationsKey: "ana",
      bornIterations: 3,
      ...overrides,
    });

  it("leaves a goal alone while its counter still reads what the goal was born with", () => {
    const targets = [created()];
    const [same] = withChosenIterations(targets, { ana: 3 });
    expect(same).toBe(targets[0]);
    expect(launchRunOverrides(same!, null)).toEqual({});
  });

  it("makes a moved counter the run's override without changing the persisted target", () => {
    const targets = [created()];
    const [moved] = withChosenIterations(targets, { ana: 2 });
    expect(launchRunOverrides(moved!, null)).toEqual({ sessionsPerTarget: 2 });
    expect(targets[0]).not.toHaveProperty("sessionsPerTarget");

    const [back] = withChosenIterations(targets, { ana: 3 });
    expect(launchRunOverrides(back!, null)).toEqual({});
  });

  it("measures a reused goal against the count it already carries", () => {
    const reused = target({
      iterationsKey: "persona-1",
      sessionsPerTarget: 2,
      environmentIds: ["env-1"],
    });
    expect(withChosenIterations([reused], { "persona-1": 2 })[0]).toBe(reused);
    expect(
      withChosenIterations([reused], { "persona-1": 4 })[0],
    ).toMatchObject({ sessionsPerTarget: 4 });
  });

  it("ignores a target with no key and a key the person never touched", () => {
    const keyless = target({ sessionsPerTarget: 2 });
    const untouched = created();
    const out = withChosenIterations([keyless, untouched], { other: 5 });
    expect(out[0]).toBe(keyless);
    expect(out[1]).toBe(untouched);
  });

  it("keeps the order and the number of targets", () => {
    const targets = [
      created({ journeyId: "a", iterationsKey: "a" }),
      created({ journeyId: "b", iterationsKey: "b" }),
    ];
    const out = withChosenIterations(targets, { a: 1, b: 3 });
    expect(out.map((t) => t.journeyId)).toEqual(["a", "b"]);
    expect(out.map((t) => t.sessionsPerTarget)).toEqual([1, undefined]);
  });
});

describe("alsoFailedNotice", () => {
  it("says what else failed in the same pass, ending in exactly one stop", () => {
    expect(alsoFailedNotice("Goal creation failed")).toBe(
      "Also, part of this launch failed: Goal creation failed.",
    );
    expect(alsoFailedNotice("  Run refused!  ")).toBe(
      "Also, part of this launch failed: Run refused!",
    );
  });
});

describe("fundingSplitOf", () => {
  it("sums the runs of a supported preview", () => {
    expect(
      fundingSplitOf(
        preview({
          runs: [
            { sponsored: 2, credits: 1, total: 3, targets: [] },
            { sponsored: 1, credits: 0, total: 1, targets: [] },
          ],
        }),
        2,
      ),
    ).toEqual({ sponsored: 3, credits: 1, total: 4 });
  });

  it("is null when sponsorship is unsupported or the preview covers a different number of runs", () => {
    expect(fundingSplitOf(preview({ supported: false }), 1)).toBeNull();
    expect(fundingSplitOf(preview(), 2)).toBeNull();
  });
});

describe("launchOutOfCreditsReason", () => {
  const REASON = "Out of MCPJam credits · resets in 3h";
  const split = (sponsored: number) => ({
    sponsored,
    credits: 15 - sponsored,
    total: 15,
  });

  it("blocks a launch the split says has nothing sponsored", () => {
    expect(
      launchOutOfCreditsReason({
        outOfCreditsReason: REASON,
        split: split(0),
        pendingGoals: 0,
        allowanceRemaining: undefined,
      }),
    ).toBe(REASON);
  });

  it("blocks when no sponsored allowance is left, even before the goals exist", () => {
    expect(
      launchOutOfCreditsReason({
        outOfCreditsReason: REASON,
        split: null,
        pendingGoals: 3,
        allowanceRemaining: 0,
      }),
    ).toBe(REASON);
  });

  it("never blocks a launch that is or may be sponsored", () => {
    for (const input of [
      { split: split(5), pendingGoals: 0, allowanceRemaining: 5 },
      // The new goals are not in the split yet.
      { split: split(0), pendingGoals: 2, allowanceRemaining: undefined },
      // Sponsorship not known here at all.
      { split: null, pendingGoals: 0, allowanceRemaining: undefined },
    ]) {
      expect(
        launchOutOfCreditsReason({ outOfCreditsReason: REASON, ...input }),
      ).toBeNull();
    }
  });

  it("never blocks while the org can spend", () => {
    expect(
      launchOutOfCreditsReason({
        outOfCreditsReason: null,
        split: split(0),
        pendingGoals: 0,
        allowanceRemaining: 0,
      }),
    ).toBeNull();
  });
});

describe("notices", () => {
  it("a split that lost sponsored conversations says what changed and that nothing launched", () => {
    expect(fundingReviewNotice(2)).toBe(
      "2 conversations will now use org credits. Select Start swarm to launch.",
    );
    expect(fundingReviewNotice(1)).toMatch(
      /1 conversation will now use org credits/,
    );
  });

  it("a 409 notice separates none-launched from a partial launch and never says the rest will retry", () => {
    const none = fundingChangedNotice({
      actualSponsored: 1,
      totalConversations: 3,
    });
    expect(none).toMatch(
      /Nothing was launched and nothing was moved to org credits/,
    );
    const partial = fundingStoppedNotice({ launched: 2, total: 3 });
    expect(partial).toMatch(/Launched 2 of 3 runs/);
    expect(partial).toMatch(/Review the split in New swarm/);
    expect(partial).not.toMatch(/retry|retrying/i);
  });

  // Saying which goals are left, not only how many, keeps someone from
  // relaunching the ones that already ran. They are named a few at a time.
  it("a partial 409 notice names the goals that were not started", () => {
    const notice = fundingStoppedNotice({
      launched: 1,
      total: 3,
      remaining: ["Ana · Refund the charge", "Ana · Cancel the plan"],
    });
    expect(notice).toMatch(
      /Not started: Ana · Refund the charge; Ana · Cancel the plan\./,
    );
    expect(notice).not.toContain("—");
  });

  it("names only the first few, and counts the rest", () => {
    const notice = fundingStoppedNotice({
      launched: 1,
      total: 6,
      remaining: ["A", "B", "C", "D", "E"],
    });
    expect(notice).toMatch(/Not started: A; B; C and 2 more\./);
  });

  it("names nothing when no goal is known", () => {
    expect(fundingStoppedNotice({ launched: 1, total: 2 })).not.toMatch(
      /Not started/,
    );
    expect(
      fundingChangedNotice({ actualSponsored: 0, totalConversations: 1 }),
    ).not.toMatch(/Not started/);
  });

  // `totalConversations` is the refused run's size, not the launch's. "now 0
  // sponsored conversations of 1" beside a 15-conversation split read as a
  // contradiction, so the numbers are said to belong to that run. A launch
  // stopped partway keeps no counts for the run, so it quotes none.
  it("a 409 notice says its numbers belong to the refused run", () => {
    const none = fundingChangedNotice({
      actualSponsored: 0,
      totalConversations: 1,
    });
    expect(none).toMatch(/A run now has 0 of its 1 conversation sponsored/);
    expect(none).not.toMatch(/conversations? of \d/);
    const partial = fundingStoppedNotice({ launched: 2, total: 15 });
    expect(partial).not.toMatch(/\d+ of its/);
  });

  // Goals launches a run with no preview and no expected count, so sending
  // someone there "to see the updated split" launched the rest on a split nobody
  // looked at, the very thing this notice exists to prevent.
  it("a partial-launch notice points back to the flow that shows the split", () => {
    const partial = fundingStoppedNotice({ launched: 2, total: 3 });
    expect(partial).not.toMatch(/from Goals|to see the updated split/i);
    expect(partial).toMatch(/New swarm/);
  });
});
