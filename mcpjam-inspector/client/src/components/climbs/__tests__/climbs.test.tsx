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
}));
vi.mock("@/lib/app-navigation", async (orig) => ({
  ...(await orig<object>()),
  useAppNavigate: () => vi.fn(),
}));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard: vi.fn(async () => true) }));
const catalog = vi.hoisted(() => ({ models: [] as { id: string; name: string }[] }));
vi.mock("@/hooks/use-hosted-model-catalog", () => ({
  useHostedModelCatalog: () => ({ hostedCatalog: catalog.models, status: "live" }),
}));

import { copyToClipboard } from "@/lib/clipboard";
import { ClimbList } from "../ClimbList";
import { ClimbPage } from "../ClimbPage";
import { shellWord } from "../ClimbStart";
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

  it("says what each climb is for, so two climbs of one run tell apart", () => {
    data["climbs:listForProject"] = [
      { ...climb, _id: "c1", changeRounds: 0 },
      { ...climb, _id: "c2", changeRounds: 0, targets: [climb.targets[0], climb.targets[3]] },
    ];
    render(<ClimbList projectId="p1" />);
    expect(
      screen.getByText("For Pass rate · The user's goal is met · Dates in the past · Tokens"),
    ).toBeTruthy();
    expect(screen.getByText("For Pass rate · Tokens")).toBeTruthy();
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
    expect(screen.getByText("Baseline round")).toBeTruthy();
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
    expect(screen.getByRole("region", { name: "Start the climb" })).toBeTruthy();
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
    // The list says a member kept it, not the rule.
    const rounds = within(screen.getByRole("list", { name: "Rounds" }));
    expect(rounds.getByText("Kept by a member")).toBeTruthy();
    expect(rounds.queryByText("Kept on a mock")).toBeNull();
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    expect(screen.getByText("A member kept this round.")).toBeTruthy();
    // The rule's reasons stay, and say they were the rule's case for reverting.
    expect(screen.getByText("The rule had reverted it, for these reasons:")).toBeTruthy();
    expect(screen.getByText("Another watched target got worse.")).toBeTruthy();
    expect(screen.queryByText("The rule reverted this round.")).toBeNull();
    // The rule's own decision needs no such line.
    cleanup();
    data["climbs:get"] = detail;
    render(<ClimbPage climbId="c1" projectId="p1" />);
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    expect(screen.queryByText(/^The rule had/)).toBeNull();
    // A member's decision on a round the rule kept, or could not judge.
    const memberOn = (reasons: string[]) => {
      cleanup();
      data["climbs:get"] = {
        ...detail,
        rounds: detail.rounds.map((r) =>
          r.number === 1 ? { ...r, verdict: "reverted", decidedBy: "member", reasons } : r,
        ),
      };
      render(<ClimbPage climbId="c1" projectId="p1" />);
      fireEvent.click(screen.getByText("Clearer date descriptions"));
    };
    memberOn(["kept_aim_better"]);
    expect(screen.getByText("The rule had kept it, for these reasons:")).toBeTruthy();
    memberOn(["lost_iterations"]);
    expect(screen.getByText("The rule could not judge it, for these reasons:")).toBeTruthy();
  });

  it("shows who decided, when, and the reason they gave", () => {
    const at = new Date(2026, 11, 4, 14, 57).getTime();
    data["projects:getProjectMembers"] = {
      members: [
        { userId: "u1", isPending: false, user: { name: "Ada Lovelace", email: "ada@example.com", imageUrl: "" } },
      ],
      canManageMembers: false,
    };
    const decided = (verdict: "kept" | "reverted", decisionReason?: string, decidedByUserId = "u1") => {
      cleanup();
      data["climbs:get"] = {
        ...detail,
        rounds: detail.rounds.map((r) =>
          r.number === 1
            ? { ...r, verdict, decidedBy: "member", decidedByUserId, decidedAt: at, decisionReason }
            : r,
        ),
      };
      render(<ClimbPage climbId="c1" projectId="p1" />);
      fireEvent.click(screen.getByText("Clearer date descriptions"));
      return within(screen.getByRole("region", { name: "Round 1" }));
    };
    let round = decided("kept", "The finding cleared, and the pass rate fell on the real tool's timeouts.");
    expect(round.getByText("Ada Lovelace kept this round on Dec 4, 14:57.")).toBeTruthy();
    expect(round.getByLabelText("Their reason").textContent).toBe(
      "The finding cleared, and the pass rate fell on the real tool's timeouts.",
    );
    round = decided("reverted", "The change only helped one case.");
    expect(round.getByText("Ada Lovelace reverted this round on Dec 4, 14:57.")).toBeTruthy();
    expect(
      within(screen.getByRole("list", { name: "Rounds" })).getByText("Reverted by a member"),
    ).toBeTruthy();
    expect(round.getByLabelText("Their reason").textContent).toBe("The change only helped one case.");
    // A revert can come without a reason, and someone no longer in the
    // project is named as a member.
    round = decided("reverted", undefined, "u2");
    expect(round.getByText("A member reverted this round on Dec 4, 14:57.")).toBeTruthy();
    expect(round.queryByLabelText("Their reason")).toBeNull();
  });

  it("reads a kept round as kept on a mock, and says what is left before the server improves", () => {
    const keptByRule = {
      ...detail,
      climb: { ...climb, runContext: { hostConfigId: "h1", clientName: "Cursor", models: ["model-a"] } },
      rounds: detail.rounds.map((r) =>
        r.number === 1 ? { ...r, verdict: "kept" as const, reasons: ["kept_aim_better"] } : r,
      ),
    };
    data["climbs:get"] = keptByRule;
    render(<ClimbPage climbId="c1" projectId="p1" />);
    const rounds = within(screen.getByRole("list", { name: "Rounds" }));
    expect(rounds.getByText("Kept on a mock")).toBeTruthy();
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    const round = within(screen.getByRole("region", { name: "Round 1" }));
    expect(round.getByText("The rule kept this round.")).toBeTruthy();
    expect(
      round.getByText(
        "This change held on a mock for model-a on Cursor, on this suite's cases. Build it into the server and rerun the suite before you call it an improvement.",
      ),
    ).toBeTruthy();

    // Without the client and model, it says whose they are.
    cleanup();
    data["climbs:get"] = { ...keptByRule, climb };
    render(<ClimbPage climbId="c1" projectId="p1" />);
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    expect(
      screen.getByText(/^This change held on a mock for the baseline run's client and model, on this suite's cases\./),
    ).toBeTruthy();

    // A member's keep is theirs, not the rule's: the change was only tried.
    cleanup();
    data["climbs:get"] = {
      ...keptByRule,
      rounds: keptByRule.rounds.map((r) =>
        r.number === 1 ? { ...r, decidedBy: "member" as const, decisionReason: "Clears the finding." } : r,
      ),
    };
    render(<ClimbPage climbId="c1" projectId="p1" />);
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    expect(screen.getByText(/^This change was tried on a mock for model-a on Cursor/)).toBeTruthy();
    // A round the rule reverted leaves nothing to build.
    cleanup();
    data["climbs:get"] = detail;
    render(<ClimbPage climbId="c1" projectId="p1" />);
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    expect(screen.queryByText(/Build it into the server/)).toBeNull();
  });

  it("shows the climb's client and model in its header, or that they were not recorded", () => {
    const header = (runContext?: ClimbDoc["runContext"]) => {
      cleanup();
      data["climbs:get"] = { ...detail, climb: { ...climb, runContext } };
      render(<ClimbPage climbId="c1" projectId="p1" />);
    };
    header({ hostConfigId: "h1", clientName: "Cursor", models: ["model-a"] });
    expect(screen.getByText("Client: Cursor · Model: model-a")).toBeTruthy();
    header({ clientName: "Cursor", models: ["model-a", "model-b", "model-a"] });
    expect(screen.getByText("Client: Cursor · Models: model-a and model-b")).toBeTruthy();
    header({ models: ["model-a"] });
    expect(screen.getByText("Client: not recorded · Model: model-a")).toBeTruthy();
    header({ hostConfigId: "h1", models: [] });
    expect(screen.getByText("Client and model not recorded")).toBeTruthy();
    header(undefined);
    expect(screen.getByText("Client and model not recorded")).toBeTruthy();
    // A hosted model shows by its catalog name, in the header and the hand-over.
    catalog.models = [{ id: "provider/model-c", name: "Model C" }];
    try {
      cleanup();
      data["climbs:get"] = {
        ...detail,
        climb: { ...climb, runContext: { clientName: "Cursor", models: ["provider/model-c"] } },
        rounds: detail.rounds.map((r) =>
          r.number === 1 ? { ...r, verdict: "kept" as const, reasons: ["kept_aim_better"] } : r,
        ),
      };
      render(<ClimbPage climbId="c1" projectId="p1" />);
      expect(screen.getByText("Client: Cursor · Model: Model C")).toBeTruthy();
      fireEvent.click(screen.getByText("Clearer date descriptions"));
      expect(screen.getByText(/^This change held on a mock for Model C on Cursor/)).toBeTruthy();
    } finally {
      catalog.models = [];
    }
  });

  it("lists the accepted findings the climb left out, with why, behind a toggle", () => {
    const reason =
      "It has its fix in the client, so no change to the server can fix it.";
    data["climbs:get"] = {
      ...detail,
      climb: {
        ...climb,
        leftOutFindings: [{ findingId: "f2", title: "Wrong time zone", reason }],
      },
    };
    render(<ClimbPage climbId="c1" projectId="p1" />);
    expect(screen.queryByText(reason)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /1 accepted finding left out/ }));
    const list = screen.getByRole("list", { name: "Findings left out" });
    expect(within(list).getByText("Wrong time zone")).toBeTruthy();
    expect(within(list).getByText(reason)).toBeTruthy();
    // A climb with none left out, or with its targets named, shows no toggle.
    cleanup();
    data["climbs:get"] = { ...detail, climb: { ...climb, leftOutFindings: [] } };
    render(<ClimbPage climbId="c1" projectId="p1" />);
    expect(screen.queryByText(/left out/)).toBeNull();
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

describe("Starting a climb", () => {
  beforeEach(() => {
    data["climbs:get"] = { ...detail, rounds: [] };
  });

  it("gives a prompt for a coding agent and the first two CLI commands, with the climb filled in", async () => {
    render(<ClimbPage climbId="c1" projectId="p1" />);
    const start = within(screen.getByRole("region", { name: "Start the climb" }));
    const prompt =
      "Run climb c1 in project p1 with the climb-an-mcp-server skill: make a new mock of Acme server for this climb, run the baseline round, then one change a round.";
    expect(start.getByText(prompt)).toBeTruthy();
    expect(
      start.getByText(
        "mcpjam cloud mocks create --project p1 --name 'Acme server (climb c1)' --server srv1 --definition '{}'",
      ),
    ).toBeTruthy();
    expect(
      start.getByText(
        "mcpjam cloud climbs round --project p1 --climb c1 --mock 'Acme server (climb c1)' --summary 'No change, to measure noise' --baseline",
      ),
    ).toBeTruthy();
    expect(
      start.getByRole("link", { name: "climb-an-mcp-server skill" }).getAttribute("href"),
    ).toMatch(/\/skills\/climb-an-mcp-server$/);
    fireEvent.click(start.getByRole("button", { name: "Copy the prompt" }));
    await waitFor(() => expect(copyToClipboard).toHaveBeenCalledWith(prompt));
  });

  it("quotes a name for the shell and leaves IDs bare", () => {
    expect(shellWord("srv1")).toBe("srv1");
    expect(shellWord("Bob's server (mock)")).toBe(`'Bob'\\''s server (mock)'`);
  });

  it("is gone once a round exists, and a stopped climb with no rounds says so", () => {
    data["climbs:get"] = detail;
    const view = render(<ClimbPage climbId="c1" projectId="p1" />);
    expect(screen.queryByRole("region", { name: "Start the climb" })).toBeNull();
    view.unmount();
    data["climbs:get"] = { ...detail, climb: { ...climb, state: "stopped" }, rounds: [] };
    render(<ClimbPage climbId="c1" projectId="p1" />);
    expect(screen.getByText("No rounds ran")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Start the climb" })).toBeNull();
  });

  it("lists the baseline round as soon as its run starts, with its status, run and moves", () => {
    const baselineRound = {
      ...detail.rounds[0]!,
      summary: "No change, to measure noise",
      status: "running" as const,
      reasons: [],
    };
    data["climbs:get"] = { ...detail, rounds: [baselineRound] };
    const view = render(<ClimbPage climbId="c1" projectId="p1" />);
    const list = within(screen.getByRole("list", { name: "Rounds" }));
    expect(list.getByText("Baseline round")).toBeTruthy();
    expect(list.getByText("Running")).toBeTruthy();
    expect(
      list.getByText(
        "Change rounds show here once their run starts. They start after the baseline round settles.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the run" })).toBeTruthy();
    view.unmount();

    // Settled, it is the starting point: no verdict, and its moves compare the
    // unchanged mock with the real server.
    const settled = {
      ...baselineRound,
      status: "settled" as const,
      reasons: ["baseline_recorded"],
      moves: [
        { key: "pass_rate", before: 75, after: 74, beforeTotal: 90, afterTotal: 90, change: "same" as const },
      ],
    };
    data["climbs:get"] = { ...detail, climb: { ...climb, state: "stopped" }, rounds: [settled] };
    render(<ClimbPage climbId="c1" projectId="p1" />);
    const stopped = within(screen.getByRole("list", { name: "Rounds" }));
    expect(stopped.getByText("Recorded")).toBeTruthy();
    expect(
      stopped.getByText("This climb was stopped after its baseline round, so no change rounds will run."),
    ).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Real server" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Unchanged mock" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Keep" })).toBeNull();
  });
});

describe("Keeping or reverting a round", () => {
  beforeEach(() => {
    data["climbs:get"] = detail;
  });

  // Round 1 is reverted, so Revert is offered once it is kept.
  const withRound1 = (verdict: "kept" | "reverted" | "not_decided") => {
    data["climbs:get"] = {
      ...detail,
      rounds: detail.rounds.map((r) => (r.number === 1 ? { ...r, verdict } : r)),
    };
  };

  const open = async (label: "Keep" | "Revert") => {
    if (label === "Revert") withRound1("kept");
    render(<ClimbPage climbId="c1" projectId="p1" />);
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    fireEvent.click(screen.getByRole("button", { name: label }));
    return within(await screen.findByRole("dialog"));
  };

  it("offers Keep or Revert only where it changes the verdict", () => {
    const offered = (verdict: "kept" | "reverted" | "not_decided") => {
      cleanup();
      withRound1(verdict);
      render(<ClimbPage climbId="c1" projectId="p1" />);
      fireEvent.click(screen.getByText("Clearer date descriptions"));
      const round = within(screen.getByRole("region", { name: "Round 1" }));
      return ["Keep", "Revert"].filter((name) => round.queryByRole("button", { name }));
    };
    expect(offered("reverted")).toEqual(["Keep"]);
    expect(offered("kept")).toEqual(["Revert"]);
    expect(offered("not_decided")).toEqual(["Keep", "Revert"]);
  });

  it("asks for a reason to keep, and sends it", async () => {
    const dialog = await open("Keep");
    const keep = dialog.getByRole("button", { name: "Keep" });
    expect(keep).toBeDisabled();
    fireEvent.change(dialog.getByLabelText("Reason"), { target: { value: "   " } });
    expect(keep).toBeDisabled();
    fireEvent.change(dialog.getByLabelText("Reason"), {
      target: { value: "  The finding cleared on every run.  " },
    });
    fireEvent.click(keep);
    await waitFor(() =>
      expect(mutations["climbRounds:setDecision"]).toHaveBeenCalledWith({
        climbId: "c1",
        number: 1,
        verdict: "kept",
        reason: "The finding cleared on every run.",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps a reason past the limit whole, and says how much to cut", async () => {
    const dialog = await open("Keep");
    const keep = dialog.getByRole("button", { name: "Keep" });
    expect(dialog.getByText("Shown beside the round. 0 of 500 characters.")).toBeTruthy();
    fireEvent.change(dialog.getByLabelText("Reason"), { target: { value: "a".repeat(512) } });
    expect(dialog.getByLabelText("Reason")).toHaveValue("a".repeat(512));
    expect(dialog.getByText("512 of 500 characters. Shorten it by 12 to save it.")).toBeTruthy();
    expect(keep).toBeDisabled();
    fireEvent.change(dialog.getByLabelText("Reason"), { target: { value: "a".repeat(500) } });
    expect(dialog.getByText("Shown beside the round. 500 of 500 characters.")).toBeTruthy();
    expect(keep).toBeEnabled();
  });

  it("reverts with or without a reason", async () => {
    let dialog = await open("Revert");
    fireEvent.click(dialog.getByRole("button", { name: "Revert" }));
    await waitFor(() =>
      expect(mutations["climbRounds:setDecision"]).toHaveBeenCalledWith({
        climbId: "c1",
        number: 1,
        verdict: "reverted",
      }),
    );
    cleanup();
    dialog = await open("Revert");
    fireEvent.change(dialog.getByLabelText("Reason (optional)"), {
      target: { value: "It only helped one case." },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Revert" }));
    await waitFor(() =>
      expect(mutations["climbRounds:setDecision"]).toHaveBeenLastCalledWith({
        climbId: "c1",
        number: 1,
        verdict: "reverted",
        reason: "It only helped one case.",
      }),
    );
  });

  it("shows the backend's refusal under the reason, and keeps what was typed", async () => {
    const refusal = "Keeping a change needs a reason. Add one in 1 to 500 characters saying why you are keeping it, and try again.";
    mutations["climbRounds:setDecision"] = vi.fn().mockRejectedValue(
      Object.assign(new Error("[Request ID: 0123456789abcdef] Server Error"), {
        data: { code: "CLIMB_DECISION_REASON_REQUIRED", message: refusal },
      }),
    );
    const dialog = await open("Keep");
    fireEvent.change(dialog.getByLabelText("Reason"), { target: { value: "Clears it." } });
    fireEvent.click(dialog.getByRole("button", { name: "Keep" }));
    expect((await dialog.findByRole("alert")).textContent).toBe(refusal);
    expect(dialog.getByLabelText("Reason")).toHaveValue("Clears it.");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("says when the decision could not be saved for another reason", async () => {
    mutations["climbRounds:setDecision"] = vi.fn().mockRejectedValue(new Error("Failed to fetch"));
    const dialog = await open("Revert");
    fireEvent.click(dialog.getByRole("button", { name: "Revert" }));
    expect((await dialog.findByRole("alert")).textContent).toBe(
      "Couldn't save your decision. Check your connection and try again.",
    );
  });
});
