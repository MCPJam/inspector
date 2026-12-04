import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
    expect(screen.getByText(/start_climb/)).toBeTruthy();
  });

  it("lists climbs with server, rounds and best round", () => {
    data["climbs:listForProject"] = [climb];
    data["climbs:get"] = detail;
    render(<ClimbList projectId="p1" />);
    expect(screen.getByText("Acme server")).toBeTruthy();
    expect(screen.getByText("2 rounds")).toBeTruthy();
    expect(screen.getByText("Round 1")).toBeTruthy();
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
    expect(screen.getByText(/submit_climb_round/)).toBeTruthy();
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
