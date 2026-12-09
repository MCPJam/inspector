import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import type { ClimbDetail, ClimbDoc } from "../climb-api";

const data: Record<string, unknown> = {};
const mutations: Record<string, ReturnType<typeof vi.fn>> = {};
const queries: [string, unknown][] = [];

vi.mock("convex/react", () => ({
  useQuery: (ref: never, args: unknown) => {
    queries.push([getFunctionName(ref), args]);
    return args === "skip" ? undefined : data[getFunctionName(ref)];
  },
  useMutation: (ref: never) => (mutations[getFunctionName(ref)] ??= vi.fn()),
  useQueries: () => ({}),
}));
vi.mock("@/lib/app-navigation", async (orig) => ({
  ...(await orig<object>()),
  useAppNavigate: () => vi.fn(),
}));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { ClimbList } from "../ClimbList";
import { ClimbPage } from "../ClimbPage";
import { reasonSentence } from "../climb-format";

const climb: ClimbDoc = {
  _id: "c1",
  projectId: "p1",
  suiteId: "s1",
  baselineRunId: "r0",
  serverId: "srv1",
  targets: [
    { key: "pass_rate", kind: "pass_rate", title: "Pass rate" },
    { key: "goal", kind: "goal", title: "The user's goal is met" },
    { key: "finding:f1", kind: "finding", title: "Dates in the past" },
    { key: "tokens", kind: "tokens", title: "Tokens" },
  ],
  state: "ready",
  bestRunId: "r1",
  bestRound: 1,
  noise: {
    passIterations: 2,
    byTarget: [
      { key: "pass_rate", iterations: 2 },
      { key: "goal", iterations: 1 },
      { key: "finding:f1", iterations: 0 },
    ],
  },
  createdAt: 1,
};

const detail: ClimbDetail = {
  climb,
  baseline: {
    pass_rate: { value: 75, total: 90 },
    goal: { value: 87, total: 90 },
    "finding:f1": { value: 5, total: 90 },
    tokens: { value: 1200 },
  },
  rounds: [
    {
      _id: "k0",
      number: 0,
      kind: "baseline",
      summary: "",
      runId: "r00",
      status: "settled",
      reasons: ["baseline_recorded"],
      moves: [],
    },
    {
      _id: "k1",
      number: 1,
      kind: "change",
      summary: "Clearer date descriptions",
      aimKey: "finding:f1",
      runId: "r1",
      status: "settled",
      verdict: "reverted",
      reasons: ["other_target_worse"],
      decidedBy: "rule",
      moves: [
        { key: "pass_rate", before: 75, after: 70, beforeTotal: 90, afterTotal: 88, change: "worse" },
        { key: "finding:f1", before: 5, after: 2, beforeTotal: 90, afterTotal: 88, change: "better" },
        { key: "tokens", change: "not_compared" },
      ],
    },
    {
      _id: "k2",
      number: 2,
      kind: "change",
      summary: "Shorter tool names",
      runId: "r2",
      status: "running",
      reasons: [],
      moves: [],
    },
  ],
};

beforeEach(() => {
  for (const k of Object.keys(data)) delete data[k];
  for (const k of Object.keys(mutations)) delete mutations[k];
  queries.length = 0;
  data["servers:getProjectServers"] = [{ _id: "srv1", name: "Acme server" }];
});

describe("ClimbList", () => {
  it("shows the empty state", () => {
    data["climbs:listForProject"] = [];
    render(<ClimbList projectId="p1" />);
    expect(screen.getByText("No climbs yet")).toBeTruthy();
    expect(screen.getByText(/Ask an agent to start one/)).toBeTruthy();
  });

  it("lists climbs with server, rounds and best round", () => {
    data["climbs:listForProject"] = [climb];
    data["climbs:get"] = detail;
    render(<ClimbList projectId="p1" />);
    expect(screen.getByText("Acme server")).toBeTruthy();
    expect(screen.getByText("2 rounds")).toBeTruthy();
    expect(screen.getByText("Round 1")).toBeTruthy();
  });

  it("shows when each climb started, so two climbs of one run differ", () => {
    const at = (h: number, m: number) => new Date(2026, 11, 4, h, m).getTime();
    data["climbs:listForProject"] = [
      { ...climb, _id: "c1", createdAt: at(14, 57), changeRounds: 1 },
      { ...climb, _id: "c2", createdAt: at(15, 2), changeRounds: 1 },
    ];
    render(<ClimbList projectId="p1" />);
    expect(screen.getByRole("columnheader", { name: "Started" })).toBeTruthy();
    expect(screen.getByText("Dec 4, 14:57")).toBeTruthy();
    expect(screen.getByText("Dec 4, 15:02")).toBeTruthy();
  });

  it("names the baseline run and counts rounds from the list, with no query per climb", () => {
    data["climbs:listForProject"] = [{ ...climb, baselineRunNumber: 12, changeRounds: 3 }];
    render(<ClimbList projectId="p1" />);
    expect(screen.getByText("Run #12")).toBeTruthy();
    expect(screen.getByText("3 rounds")).toBeTruthy();
    expect(queries.filter(([name, args]) => name === "climbs:get" && args !== "skip")).toEqual([]);
  });
});

describe("ClimbPage", () => {
  beforeEach(() => {
    data["climbs:get"] = detail;
  });

  it("renders targets with baseline numbers and rounds", () => {
    render(<ClimbPage climbId="c1" projectId="p1" />);
    expect(screen.getByText("75 of 90 iterations")).toBeTruthy();
    expect(screen.getByText("87 of 90")).toBeTruthy();
    expect(screen.getByText("5 of 90 iterations fail")).toBeTruthy();
    expect(screen.getByText("1,200 tokens")).toBeTruthy();
    expect(screen.getAllByText("Shorter tool names").length).toBeGreaterThan(0);
    expect(screen.getByText("Running")).toBeTruthy();
  });

  it("shows each target's best number so far beside the baseline run's", () => {
    // hc-noise: 8 of 15 on the real server, 6 on the unchanged mock, then a
    // kept round at 10 of 15 with the finding cleared.
    const pair = [
      { key: "pass_rate", kind: "pass_rate" as const, title: "Pass rate" },
      { key: "finding:f1", kind: "finding" as const, title: "Unindexed repository" },
    ];
    const r0 = {
      _id: "k0",
      number: 0,
      kind: "baseline" as const,
      summary: "",
      runId: "m0",
      status: "settled" as const,
      reasons: ["baseline_recorded"],
      moves: [
        { key: "pass_rate", before: 8, after: 6, beforeTotal: 15, afterTotal: 15, change: "same" as const },
        { key: "finding:f1", before: 3, after: 3, beforeTotal: 3, afterTotal: 3, change: "same" as const },
      ],
    };
    const r1 = {
      ...r0,
      _id: "k1",
      number: 1,
      kind: "change" as const,
      summary: "Saved answer",
      aimKey: "finding:f1",
      runId: "m1",
      verdict: "kept" as const,
      reasons: ["kept_aim_better"],
      moves: [
        { key: "pass_rate", before: 6, after: 10, beforeTotal: 15, afterTotal: 15, change: "better" as const },
        { key: "finding:f1", before: 3, after: 0, beforeTotal: 3, afterTotal: 3, change: "better" as const },
      ],
    };
    const show = (bestRunId: string, rounds: ClimbDetail["rounds"]) => {
      data["climbs:get"] = {
        climb: { ...climb, targets: pair, bestRunId, bestRound: undefined },
        baseline: { pass_rate: { value: 8, total: 15 }, "finding:f1": { value: 3, total: 3 } },
        rounds,
      };
      return render(<ClimbPage climbId="c1" projectId="p1" />);
    };
    const cards = () => within(screen.getByRole("region", { name: "Climb for" }));

    // Before the baseline round, the best is the baseline run itself.
    let view = show("r0", []);
    expect(cards().queryByText(/Best so far/)).toBeNull();
    expect(cards().getByText("8 of 15 iterations").parentElement?.textContent).toBe(
      "Baseline run: 8 of 15 iterations",
    );
    view.unmount();

    // After it, rounds are compared with the unchanged mock's run.
    view = show("m0", [r0]);
    expect(cards().getByText("6 of 15 iterations").parentElement?.textContent).toBe(
      "Best so far (baseline on the mock): 6 of 15 iterations",
    );
    view.unmount();

    // Once a round is kept, with its own run's numbers.
    show("m1", [r0, r1]);
    expect(cards().getByText("10 of 15 iterations").parentElement?.textContent).toBe(
      "Best so far (round 1): 10 of 15 iterations",
    );
    expect(cards().getByText("0 of 3 iterations fail")).toBeTruthy();
    expect(cards().getByText("8 of 15 iterations")).toBeTruthy();
  });

  it("shows each target's own noise, and the next step without a round", () => {
    const { unmount } = render(<ClimbPage climbId="c1" projectId="p1" />);
    expect(screen.getByText("Baseline on the mock")).toBeTruthy();
    const targets = within(screen.getByRole("region", { name: "Climb for" }));
    expect(targets.getByText("Noise: 2 iterations")).toBeTruthy();
    expect(targets.getByText("Noise: 1 iteration")).toBeTruthy();
    expect(targets.getByText("Noise: 0 iterations")).toBeTruthy();
    // Tokens have a 10% margin, not a noise.
    expect(targets.getAllByText(/^Noise:/)).toHaveLength(3);
    unmount();
    // A climb from before per-target noise uses the pass rate's for all.
    data["climbs:get"] = {
      ...detail,
      climb: { ...climb, noise: { passIterations: 2 } },
    };
    const old = render(<ClimbPage climbId="c1" projectId="p1" />);
    expect(screen.getAllByText("Noise: 2 iterations")).toHaveLength(3);
    old.unmount();
    data["climbs:get"] = { ...detail, rounds: [] };
    render(<ClimbPage climbId="c1" projectId="p1" />);
    expect(screen.getByText(/submit this as the baseline round/)).toBeTruthy();
  });

  it("shows each move and the rule's reason for the selected round", () => {
    render(<ClimbPage climbId="c1" projectId="p1" />);
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    expect(screen.getByText("Worse")).toBeTruthy();
    expect(screen.getByText("Better")).toBeTruthy();
    expect(screen.getByText("Not compared")).toBeTruthy();
    expect(screen.getByText(/Another watched target got worse/)).toBeTruthy();
    // Each side shows its own run's count of iterations.
    const table = within(screen.getByRole("table"));
    expect(table.getByText("75 of 90 iterations")).toBeTruthy();
    expect(table.getByText("70 of 88 iterations")).toBeTruthy();
  });

  it("says who decided a round, apart from the rule's reasons", () => {
    render(<ClimbPage climbId="c1" projectId="p1" />);
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    expect(screen.getByText("The rule reverted this round.")).toBeTruthy();
    cleanup();
    data["climbs:get"] = {
      ...detail,
      rounds: detail.rounds.map((r) =>
        r.number === 1 ? { ...r, verdict: "kept", decidedBy: "member" } : r,
      ),
    };
    render(<ClimbPage climbId="c1" projectId="p1" />);
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    expect(screen.getByText("A member kept this round.")).toBeTruthy();
    expect(screen.getByText("Another watched target got worse.")).toBeTruthy();
    expect(screen.queryByText(/reverted/)).toBeNull();
  });

  it.each([
    ["Keep", "kept"],
    ["Revert", "reverted"],
  ])("%s calls setDecision after confirming", async (label, verdict) => {
    render(<ClimbPage climbId="c1" projectId="p1" />);
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    fireEvent.click(screen.getByRole("button", { name: label }));
    const dialog = await screen.findByRole("dialog");
    expect(mutations["climbRounds:setDecision"]?.mock.calls ?? []).toHaveLength(0);
    const confirm = Array.from(dialog.querySelectorAll("button")).find(
      (b) => b.textContent === label,
    ) as HTMLButtonElement;
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(mutations["climbRounds:setDecision"]).toHaveBeenCalledWith({
        climbId: "c1",
        number: 1,
        verdict,
      }),
    );
  });

  it("describes every reason the keep rule can give", () => {
    const unknown = reasonSentence("not_a_reason");
    for (const code of [
      "kept_aim_better",
      "aim_did_not_move",
      "aim_worse",
      "other_target_worse",
      "drifted_from_baseline",
      "run_not_completed",
      "lost_iterations",
      "not_comparable",
      "run_did_not_finish",
      "goal_not_graded",
      "baseline_recorded",
    ]) {
      expect(reasonSentence(code)).not.toBe(unknown);
    }
  });

  it("stops the climb", () => {
    render(<ClimbPage climbId="c1" projectId="p1" />);
    fireEvent.click(screen.getByRole("button", { name: "Stop climb" }));
    expect(mutations["climbs:stop"]).toHaveBeenCalledWith({ climbId: "c1" });
  });
});
