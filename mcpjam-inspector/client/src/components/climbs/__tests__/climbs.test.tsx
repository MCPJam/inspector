import { roundSkills } from "../../../../../../sdk/tests/fixtures/round-skills.js";
import { measurement } from "../../../../../../sdk/tests/fixtures/climb-measurement.js";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import type { CaseMove, ClimbDetail, ClimbDoc } from "../climb-api";

const data: Record<string, unknown> = {};
const mutations: Record<string, ReturnType<typeof vi.fn>> = {};
const queries: [string, unknown][] = [];
// Saved mock versions by `mockId@version`, as `mockServers:getMock` answers them.
const versions: Record<string, unknown> = {};
const versionReads: string[] = [];

vi.mock("convex/react", () => ({
  useQuery: (ref: never, args: unknown) => {
    queries.push([getFunctionName(ref), args]);
    return args === "skip" ? undefined : data[getFunctionName(ref)];
  },
  useMutation: (ref: never) => (mutations[getFunctionName(ref)] ??= vi.fn()),
  // As Convex answers it: each mock version's value, or the Error it failed
  // with. Other queries, such as the sign-in reads, stay loading.
  useQueries: (wanted: Record<string, { query: never; args: { mockId?: string; version?: number } }>) =>
    Object.fromEntries(
      Object.entries(wanted).flatMap(([name, { query, args }]) => {
        if (getFunctionName(query) === "climbs:findingReason") {
          queries.push([getFunctionName(query), args]);
          return [[name, data["climbs:findingReason"]]];
        }
        if (getFunctionName(query) === "climbs:roundSkillEvidence") {
          queries.push([getFunctionName(query), args]);
          return [[name, data["climbs:roundSkillEvidence"]]];
        }
        if (getFunctionName(query) !== "mockServers:getMock") return [];
        const key = `${args.mockId}@${args.version}`;
        versionReads.push(`${getFunctionName(query)} ${key}`);
        return [[name, key in versions ? versions[key] : new Error(`no version ${key}`)]];
      }),
    ),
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
      mockServerId: "m1",
      mockVersion: 1,
      runId: "r00",
      againstRunId: "r0",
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
      mockServerId: "m1",
      mockVersion: 2,
      runId: "r1",
      againstRunId: "r00",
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
      mockServerId: "m1",
      mockVersion: 3,
      runId: "r2",
      againstRunId: "r00",
      status: "running",
      reasons: [],
      moves: [],
    },
  ],
};

beforeEach(() => {
  for (const k of Object.keys(data)) delete data[k];
  for (const k of Object.keys(mutations)) delete mutations[k];
  for (const k of Object.keys(versions)) delete versions[k];
  queries.length = 0;
  versionReads.length = 0;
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
      mockServerId: "m1",
      mockVersion: 1,
      againstRunId: "r0",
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
      mockVersion: 2,
      againstRunId: "m0",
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

  it("names the client's Progressive tools setting, and warns when every round sends every tool", () => {
    const header = (runContext: ClimbDoc["runContext"]) => {
      cleanup();
      data["climbs:get"] = { ...detail, climb: { ...climb, runContext } };
      render(<ClimbPage climbId="c1" projectId="p1" />);
    };
    const warning = () => screen.queryByRole("note", { name: "Every round sends every tool" });
    header({ hostConfigId: "h1", clientName: "MCPJam", models: ["model-a"], progressiveTools: "off" });
    expect(screen.getByText("Client: MCPJam · Model: model-a · Progressive tools: Off")).toBeTruthy();
    const note = within(warning()!);
    expect(note.getByText(/^MCPJam has Progressive tools off, so every round sends the model all tool definitions/)).toBeTruthy();
    expect(note.getByText("To measure what their users see, climb from a run on a client with Progressive tools on or Auto.")).toBeTruthy();
    header({ hostConfigId: "h1", clientName: "Cursor", models: ["model-a"], progressiveTools: "auto" });
    expect(screen.getByText("Client: Cursor · Model: model-a · Progressive tools: Auto")).toBeTruthy();
    expect(warning()).toBeNull();
    header({ hostConfigId: "h1", clientName: "Claude Code", models: ["model-a"], progressiveTools: "native" });
    expect(screen.getByText("Client: Claude Code · Model: model-a")).toBeTruthy();
    expect(warning()).toBeNull();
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

describe("Server skills", () => {
  function show(evidence: unknown, enabled = true) {
    data["climbs:get"] = {
      ...detail, rounds: detail.rounds.map((r) => r.number === 2 ? {
        ...r, status: "settled", liveSkillsEnabled: enabled || undefined,
        reasons: ["member_decision_required"], summary: "Remove lookup",
      } : r),
    };
    data["climbs:roundSkillEvidence"] = evidence;
    render(<ClimbPage climbId="c1" projectId="p1" />);
  }

  it("does not query or invent skill history for older rounds", () => {
    show(null, false);
    expect(screen.queryByRole("region", { name: "Server skills" })).toBeNull();
    expect(queries.some(([key]) => key === "climbs:roundSkillEvidence")).toBe(false);
  });

  it("shows the observed change, then delivery, verified reads and file digests on demand", () => {
    show(roundSkills());
    expect(queries).toContainEqual(["climbs:roundSkillEvidence", { climbId: "c1", number: 2 }]);
    const section = within(screen.getByRole("region", { name: "Server skills" }));
    expect(section.getByText(/Parent · Skills changed in 1 case/)).toBeTruthy();
    expect(section.queryByText("Delivered")).toBeNull();
    fireEvent.click(section.getByRole("button", { name: /search · Changed/ }));
    expect(section.getByText(/This round · No skills offered/)).toBeTruthy();
    expect(section.getByText("Delivered")).toBeTruthy();
    expect(section.getByText("Excluded")).toBeTruthy();
    expect(section.getByText("1")).toBeTruthy();
    expect(section.queryByText(/Manifest · version-1/)).toBeNull();
    fireEvent.click(section.getByRole("button", { name: /Files and reads/ }));
    expect(section.getByText(/Verified · skill:.*reference.md reference/)).toBeTruthy();
  });

  it("distinguishes a missing catalog from zero skills", () => {
    const rows = roundSkills();
    for (const turn of rows.candidate.observations) turn.discovery = "partial";
    show(rows);
    const section = within(screen.getByRole("region", { name: "Server skills" }));
    expect(section.getByText(/Parent · Unknown/)).toBeTruthy();
    fireEvent.click(section.getByRole("button", { name: "search" }));
    expect(section.getByText(/This round · Unknown/)).toBeTruthy();
    expect(section.queryByText(/No skills offered/)).toBeNull();
  });

  it.each([null, new Error("private details")])("leaves the selected round usable on an unavailable read", (evidence) => {
    show(evidence);
    expect(screen.getByText(/Skill delivery is unknown. Open the run/)).toBeTruthy();
    expect(screen.queryByText("private details")).toBeNull();
    expect(screen.getByRole("link", { name: "Open the run" })).toBeTruthy();
  });
});

describe("Cases that changed", () => {
  const fixed: CaseMove = {
    caseKey: "dates",
    title: "Finds next week's dates",
    before: 0,
    beforeTotal: 3,
    after: 3,
    afterTotal: 3,
    change: "better",
  };
  const broken: CaseMove = {
    caseKey: "search",
    title: "Searches the docs",
    before: 3,
    beforeTotal: 3,
    after: 2,
    afterTotal: 3,
    change: "worse",
  };
  const withCases = (zero?: CaseMove[], one?: CaseMove[]): ClimbDetail => ({
    ...detail,
    climb: {
      ...climb,
      targets: climb.targets.map((t) => (t.key === "finding:f1" ? { ...t, caseKeys: ["dates"] } : t)),
    },
    rounds: detail.rounds.map((r) =>
      r.number === 0 ? { ...r, cases: zero } : r.number === 1 ? { ...r, cases: one } : r,
    ),
  });
  const rows = () =>
    within(screen.getByRole("region", { name: "Cases that changed" }))
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.textContent);

  const measured = (value = measurement) => {
    const result = withCases([], []);
    result.rounds = result.rounds.map((r) => r.number === 2 ? {
      ...r, parentRunId: "r1", againstRunId: "r1", originalCases: [fixed, broken],
      measurement: value, summary: "Remove lookup", aimKey: value.target,
      removals: [{ kind: "tool", name: "lookup" }], status: "settled",
      verdict: "not_decided", reasons: ["member_decision_required"],
    } : r);
    data["climbs:get"] = result;
    render(<ClimbPage climbId="c1" projectId="p1" />);
    return within(screen.getByRole("region", { name: "Round measurements" }));
  };

  it("shows both comparisons, with the reason and next action beside the raw numbers", () => {
    const view = measured();
    expect(view.getByText(/Target · Tokens per task/)).toBeTruthy();
    const parent = within(view.getByRole("region", { name: /Parent/ }));
    const original = within(view.getByRole("region", { name: "Round 0 (baseline)" }));
    expect(parent.getAllByText("17 of 20")).toHaveLength(2);
    expect(parent.getByText("900")).toBeTruthy();
    expect(parent.getByText("700")).toBeTruthy();
    expect(parent.getByText("720")).toBeTruthy();
    expect(parent.getByText(/Add cases/)).toBeTruthy();
    expect(original.getByText("14 of 20")).toBeTruthy();
    expect(original.getAllByText("Unavailable")).toHaveLength(2);
    expect(parent.queryByText("Mixed results")).toBeNull();
    fireEvent.click(parent.getByRole("button", { name: "Details · 1 matched case" }));
    expect(parent.getByText(/Independent case groups · 1/)).toBeTruthy();
    expect(parent.getByText("Mixed results")).toBeTruthy();
    expect(parent.getByText("200")).toBeTruthy();
    expect(parent.getByText(/goals or personas with no cases/)).toBeTruthy();
    expect(original.queryByText("Mixed results")).toBeNull();
    fireEvent.click(original.getByRole("button", { name: "Details · 1 matched case" }));
    expect(original.getByText(/missing token counts/)).toBeTruthy();
  });

  it("groups unverified setup details without suggesting another run", () => {
    const view = measured({
      ...measurement,
      parent: {
        ...measurement.parent, independentFamilies: null, next: "repair_evidence",
        reasons: ["missing_context", "missing_inventory", "unknown_independence", "unknown_coverage"],
      },
    });
    const parent = within(view.getByRole("region", { name: "Parent (round 1)" }));
    expect(parent.getByText(/Open the details/)).toBeTruthy();
    expect(parent.queryByText(/run settings/)).toBeNull();
    fireEvent.click(parent.getByRole("button", { name: "Details · 1 matched case" }));
    expect(parent.getByText(/verify run settings, the tools and skills/)).toBeTruthy();
    expect(parent.queryByText(/repeat|run both versions again|Independent case groups/i)).toBeNull();
  });

  it("shows the suggested repeat without treating descriptive results as a verdict", () => {
    const view = measured({
      ...measurement,
      parent: { ...measurement.parent, status: "descriptive", reasons: [], next: "repeat_unstable" },
    });
    const parent = within(view.getByRole("region", { name: "Parent (round 1)" }));
    expect(parent.queryByText(/Review before deciding/)).toBeNull();
    expect(parent.getByText(/Repeat the cases/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Revert" })).toBeTruthy();
  });

  it("leaves a missing parent unavailable even when the original has results", () => {
    const view = measured({
      ...measurement, target: "pass_rate",
      parent: {
        ...measurement.parent, reasons: ["dataset_changed", "ungraded"],
        next: "rerun_both", cases: [], missingCases: ["dates"], repeat: [],
        before: null, after: null, independentFamilies: null,
      },
    });
    const parent = within(view.getByRole("region", { name: /Parent/ }));
    expect(parent.getByText(/Overall results unavailable/)).toBeTruthy();
    expect(parent.getByText(/Run both versions again/)).toBeTruthy();
    expect(parent.queryByRole("table")).toBeNull();
    fireEvent.click(parent.getByRole("button", { name: "Details · 0 matched cases" }));
    expect(parent.getByText(/iteration has no grade/)).toBeTruthy();
    expect(parent.getByText(/Finds next week's dates/)).toBeTruthy();
    expect(view.getByText("14 of 20")).toBeTruthy();
  });

  it("keeps group results separate from the original comparison", () => {
    const result = withCases([], [broken]);
    result.rounds = result.rounds.map((r) => r.number === 1 ? {
      ...r, parentRunId: "r00", originalCases: [fixed],
      removals: [{ kind: "tool", name: "lookup" }, { kind: "skill", name: "skill://docs" }],
    } : r);
    data["climbs:get"] = result;
    render(<ClimbPage climbId="c1" projectId="p1" />);
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    expect(screen.getByText(/Removed: lookup, skill:/)).toBeTruthy();
    expect(screen.getByText(/measure the group/)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Round measurements" })).toBeNull();
    expect(screen.getByRole("region", { name: /vs. Parent/ }).textContent).toContain("Worse");
    expect(screen.getByRole("region", { name: /vs. Unchanged mock/ }).textContent).toContain("Better");
  });

  it("leaves out the group note for a single removal", () => {
    const result = withCases([], [broken]);
    result.rounds = result.rounds.map((r) => r.number === 1 ? {
      ...r, parentRunId: "r00", originalCases: [], removals: [{ kind: "tool", name: "lookup" }],
    } : r);
    data["climbs:get"] = result;
    render(<ClimbPage climbId="c1" projectId="p1" />);
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    expect(screen.getByText("Removed: lookup")).toBeTruthy();
    expect(screen.queryByText(/measure the group/)).toBeNull();
  });

  it("lists a round's cases worse first, marking the aim's and those that moved in the baseline round", () => {
    data["climbs:get"] = withCases([broken], [fixed, broken]);
    render(<ClimbPage climbId="c1" projectId="p1" />);
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    expect(rows()).toEqual([
      "Searches the docsAlso moved in the baseline round, where nothing changed3 of 3 passed2 of 3 passedWorse",
      "Finds next week's dates (aim)0 of 3 passed3 of 3 passedBetter",
    ]);
  });

  it("calls the baseline round's cases the noise, says when none moved, and shows nothing for older rounds", () => {
    data["climbs:get"] = withCases([broken], undefined);
    const view = render(<ClimbPage climbId="c1" projectId="p1" />);
    fireEvent.click(within(screen.getByRole("list", { name: "Rounds" })).getByText("Baseline round"));
    const section = within(screen.getByRole("region", { name: "Cases that changed" }));
    expect(section.getByText(/Nothing changed, so these differences are the noise\./)).toBeTruthy();
    expect(section.getByRole("columnheader", { name: "Unchanged mock" })).toBeTruthy();
    // Round 1 settled before rounds recorded their cases.
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    expect(screen.queryByRole("region", { name: "Cases that changed" })).toBeNull();
    view.unmount();

    data["climbs:get"] = withCases([], []);
    render(<ClimbPage climbId="c1" projectId="p1" />);
    fireEvent.click(within(screen.getByRole("list", { name: "Rounds" })).getByText("Baseline round"));
    expect(screen.getByText("The unchanged mock passed every case as often as the real server did.")).toBeTruthy();
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    expect(screen.getByText("Every case passed as often as in the run this round was compared with.")).toBeTruthy();
  });
});

describe("What a round changed, and the hand-over", () => {
  const listingJson = JSON.stringify({
    tools: [
      {
        name: "find_dates",
        description: "Finds dates.",
        inputSchema: {
          type: "object",
          properties: { from: { type: "string", description: "Start date." } },
        },
      },
    ],
  });
  const version = (n: number, definition: object) => ({
    mockId: "m1",
    name: "Acme server (climb 000001)",
    version: n,
    definitionJson: JSON.stringify(definition),
    discovery: { visibility: "project", listingJson },
    hasDiscovery: true,
  });
  const clearer = "Finds dates. Dates are in the future unless the user says otherwise.";
  const kept: ClimbDetail = {
    ...detail,
    climb: { ...climb, runContext: { clientName: "Cursor", models: ["model-a"] } },
    rounds: detail.rounds.map((r) =>
      r.number === 1 ? { ...r, verdict: "kept" as const, reasons: ["kept_aim_better"] } : r,
    ),
  };

  beforeEach(() => {
    versions["m1@1"] = version(1, {});
    versions["m1@2"] = version(2, { tools: { find_dates: { description: clearer } } });
    versions["m1@3"] = version(3, {
      tools: { find_dates: { description: clearer, params: { from: { description: "A date in the future." } } } },
    });
  });
  afterEach(() => {
    catalog.models = [];
  });

  it("shows what the selected round changed, with the real server's value before it", async () => {
    data["climbs:get"] = detail;
    render(<ClimbPage climbId="c1" projectId="p1" />);
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    const changed = within(await screen.findByRole("region", { name: "What this round changed" }));
    expect(await changed.findByText("Compared with the baseline round's mock: version 1 to 2.")).toBeTruthy();
    expect(changed.getByText('Changed the description of "find_dates"')).toBeTruthy();
    expect(changed.getByText("Before (real server)")).toBeTruthy();
    expect(changed.getByText("Finds dates.")).toBeTruthy();
    expect(changed.getByText(clearer)).toBeTruthy();
    expect(changed.queryByText(/This round changed \d+ fields/)).toBeNull();
    expect(versionReads).toEqual(expect.arrayContaining(["mockServers:getMock m1@2", "mockServers:getMock m1@1"]));
  });

  it("says when a round changed more than one field, could not be read, or its mock was deleted", async () => {
    data["climbs:get"] = detail;
    render(<ClimbPage climbId="c1" projectId="p1" />);
    // Round 2 is selected first: it changed two fields against the baseline round's mock.
    expect(
      await screen.findByText(
        "This round changed 2 fields. Its verdict covers them together, so it cannot say which one moved the numbers.",
      ),
    ).toBeTruthy();
    delete versions["m1@2"];
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    expect(await screen.findByText("Couldn't read this round's mock. Reload the page to try again.")).toBeTruthy();
    expect(screen.queryByText(/was deleted/)).toBeNull();

    cleanup();
    versions["m1@2"] = Object.assign(new Error("This mock has no version 2."), {
      data: { code: "MOCK_VERSION_NOT_FOUND" },
    });
    render(<ClimbPage climbId="c1" projectId="p1" />);
    fireEvent.click(screen.getByText("Clearer date descriptions"));
    expect(await screen.findByText("This climb's mock was deleted, so this round's changes can't be shown.")).toBeTruthy();
    expect(screen.queryByText(/Couldn't read/)).toBeNull();
  });

  it("hands over the best round's changes with the real value now, and copies them as a prompt", async () => {
    // The prompt names a model by its recorded id, as the CLI's does, though the page shows the catalog's name.
    catalog.models = [{ id: "model-a", name: "Model A" }];
    data["climbs:get"] = kept;
    render(<ClimbPage climbId="c1" projectId="p1" />);
    const handOver = within(await screen.findByRole("region", { name: "Changes to make in Acme server" }));
    expect(await handOver.findByText('1. Change the description of the tool "find_dates".')).toBeTruthy();
    expect(handOver.getByText("Now")).toBeTruthy();
    expect(handOver.getByText("Finds dates.")).toBeTruthy();
    expect(handOver.getByText("Change to")).toBeTruthy();
    expect(handOver.getByText(clearer)).toBeTruthy();
    expect(handOver.getByText("mcpjam cloud climbs changes --climb c1")).toBeTruthy();
    fireEvent.click(handOver.getByRole("button", { name: "Copy fix prompt" }));
    await waitFor(() => expect(copyToClipboard).toHaveBeenCalled());
    const prompt = vi.mocked(copyToClipboard).mock.calls.at(-1)?.[0] ?? "";
    expect(prompt).toContain('Change the MCP server "Acme server" in its source code');
    expect(prompt).toContain("run with model-a on Cursor.");
    expect(prompt).not.toContain("Model A");
    expect(prompt).toContain("Kept: round 1 (Clearer date descriptions).");
    expect(prompt).toContain("`mcpjam cloud eval run --suite s1` and compare it with the climb's best run, r1.");
  });

  it("says why the hand-over has no real values: private to another member, or never saved", async () => {
    const without = (hasDiscovery: boolean) => {
      for (const key of ["m1@1", "m1@2"]) {
        const { discovery: _, ...row } = versions[key] as Record<string, unknown>;
        versions[key] = { ...row, hasDiscovery };
      }
    };
    without(true);
    data["climbs:get"] = kept;
    render(<ClimbPage climbId="c1" projectId="p1" />);
    const region = () => within(screen.getByRole("region", { name: "Changes to make in Acme server" }));
    expect(
      await screen.findByText(
        "The real server's values are private to the member who saved them, so each change shows only the new value.",
      ),
    ).toBeTruthy();
    expect(region().queryByText("Now")).toBeNull();

    cleanup();
    without(false);
    render(<ClimbPage climbId="c1" projectId="p1" />);
    expect(
      await screen.findByText("No copy of the real server's values was saved with the mock, so each change shows only the new value."),
    ).toBeTruthy();
  });

  it("shows no hand-over until a change is kept", async () => {
    data["climbs:get"] = detail;
    render(<ClimbPage climbId="c1" projectId="p1" />);
    await screen.findByRole("region", { name: "What this round changed" });
    expect(screen.queryByRole("region", { name: /Changes to make/ })).toBeNull();
  });
});

describe("Starting a climb", () => {
  beforeEach(() => {
    data["climbs:get"] = { ...detail, rounds: [] };
  });

  it("gives a prompt for a coding agent and the CLI commands for the first round, with the climb filled in", async () => {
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
    // The forwarding check comes before the baseline, which would measure a block.
    expect(
      start.getByText("mcpjam cloud mocks policy get --project p1 --mock 'Acme server (climb c1)'"),
    ).toBeTruthy();
    const baseline =
      "mcpjam cloud climbs round --project p1 --climb c1 --mock 'Acme server (climb c1)' --summary 'No change, to measure noise' --baseline --request-key baseline-c1";
    expect(start.getByText(baseline)).toBeTruthy();
    fireEvent.click(start.getByRole("button", { name: "Copy the command that runs the baseline round" }));
    await waitFor(() => expect(copyToClipboard).toHaveBeenCalledWith(baseline));
    expect(
      start.getByRole("link", { name: "climb-an-mcp-server skill" }).getAttribute("href"),
    ).toMatch(/\/skills\/climb-an-mcp-server$/);
    fireEvent.click(start.getByRole("button", { name: "Copy the prompt" }));
    await waitFor(() => expect(copyToClipboard).toHaveBeenCalledWith(prompt));
  });

  it("keeps the finding out of the prompt and the aim off the control", async () => {
    data["climbs:get"] = { ...detail, climb: { ...climb, objective: "tokens" }, rounds: [] };
    data["climbs:findingReason"] = "Repeated private lookup";
    render(<ClimbPage preview suiteId="s1" climbId="c1" projectId="p1" />);
    expect(queries).toContainEqual(["climbs:findingReason", { projectId: "p1", climbId: "c1" }]);
    expect(screen.getByText("Finding: Repeated private lookup")).toBeTruthy();
    const start = within(screen.getByRole("region", { name: "Start the climb" }));
    expect(start.getByText(/--baseline --request-key/).textContent).not.toContain("--aim");
    fireEvent.click(start.getByRole("button", { name: "Copy the prompt" }));
    await waitFor(() => expect(copyToClipboard).toHaveBeenCalledWith(expect.stringContaining("--aim tokens")));
    expect(vi.mocked(copyToClipboard).mock.calls.at(-1)?.[0]).not.toContain("private lookup");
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

  it("can't be dismissed while its save is pending", async () => {
    let finish = () => {};
    mutations["climbRounds:setDecision"] = vi.fn(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    const dialog = await open("Revert");
    fireEvent.click(dialog.getByRole("button", { name: "Revert" }));
    await waitFor(() => expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled());
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeTruthy();
    finish();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    delete mutations["climbRounds:setDecision"];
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
