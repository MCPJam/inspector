import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";

const state = vi.hoisted(() => ({
  decision: undefined as unknown,
  matches: undefined as unknown,
  queue: undefined as unknown,
  notes: [] as unknown[],
  found: { suggestions: [], findings: [] } as unknown,
  me: { _id: "ana" } as unknown,
  members: [] as unknown[],
}));
const readStatus = vi.hoisted(() => vi.fn(async () => state.decision));
const mutations = vi.hoisted(() => ({
  calls: [] as [string, unknown][],
  fail: new Set<string>(),
  hold: null as Promise<void> | null,
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: never) => {
    const name = getFunctionName(ref);
    if (name === "reviewQueue:similarSessions") return state.matches;
    if (name === "reviewQueue:getForRun") return state.queue;
    if (name === "sessionNotes:listForRun") return state.notes;
    if (name === "users:getCurrentUser") return state.me;
    if (name === "projects:getProjectMembers") return state.members;
    return state.found;
  },
  useMutation: (ref: never) => {
    const name = getFunctionName(ref);
    if (name === "reviewQueue:decisionStatus") return readStatus;
    return async (args: unknown) => {
      mutations.calls.push([name, args]);
      if (mutations.hold) await mutations.hold;
      if (mutations.fail.has(name)) throw new Error("offline");
      return name === "reviewFindings:propose" ? ["f1"] : null;
    };
  },
  useAction: () => async () => ({ messages: [] }),
}));
vi.mock("../../evals/trace-viewer", () => ({
  TraceViewer: () => <div data-testid="trace" />,
}));

import { ReviewView } from "../review-view";

const item = (id: string, result: "passed" | "failed", reason: unknown) => ({
  sessionId: id,
  iterationId: `it-${id}`,
  caseKey: "c1",
  caseTitle: `Case ${id}`,
  environment: `Client ${id}`,
  result,
  reason,
  digest: { prompt: "p", toolCalls: [] },
});
const suggestion = {
  id: "sg1",
  title: "Wrong date format",
  rootCause: "The tool wants ISO dates.",
  recommendation: "Accept both spellings.",
  affected: [{ sessionId: "s1", caseKey: "c1" }],
  decision: null,
};

beforeEach(() => {
  cleanup();
  mutations.calls = [];
  mutations.fail.clear();
  mutations.hold = null;
  state.queue = {
    total: 3,
    items: [
      item("s1", "failed", { kind: "group", groupSize: 4, groupIndex: 0 }),
      item("s2", "passed", { kind: "same_case" }),
      item("s3", "passed", { kind: "random" }),
    ],
  };
  state.notes = [];
  state.found = { suggestions: [suggestion], findings: [] };
  state.me = { _id: "ana" };
  state.members = [
    { userId: "ana", user: { name: "Ana Ruiz" } },
    { userId: "ben", user: { name: "Ben Ito" } },
  ];
});

describe("ReviewView", () => {
  it.each(["proposed", "stale"])("reveals only the linked decision (%s)", async (status) => {
    state.found = {
      suggestions: [suggestion],
      findings: ["first", "second"].map((_id) => ({
        _id, title: _id, source: "agent", status: "proposed", sessionIds: ["s1"],
      })),
    };
    state.decision = { status, findingId: "second" };
    const user = userEvent.setup();
    render(<ReviewView runId="r1" projectId="p1" preview blind
      decision={{ suiteId: "suite", findingId: "second", decidedAt: null }} />);
    expect(screen.queryByText("second")).toBeNull();
    screen.getByTestId("review-view").focus();
    await user.keyboard("s");
    await user.click(screen.getByRole("button", { name: "Reveal suggestions" }));
    expect(mutations.calls).toEqual([]);
    expect(readStatus).toHaveBeenCalledWith({ projectId: "p1", suiteId: "suite", runId: "r1", findingId: "second" });
    expect(screen.queryByText("first")).toBeNull();
    if (status === "stale") {
      expect(screen.queryByText("second")).toBeNull();
      expect(screen.getByRole("status")).toHaveTextContent("no longer available");
    } else {
      expect(screen.getByText("second")).toBeVisible();
      await user.keyboard("d");
      expect(mutations.calls).toContainEqual([
        "reviewFindings:decide", expect.objectContaining({ findingId: "second", decision: "dismiss" }),
      ]);
    }
  });

  it.each(["cancel", "escape", "confirm"])(
    "keeps shortcuts working after Sort %s",
    async (exit) => {
      const user = userEvent.setup();
      render(<ReviewView runId="r1" blind />);
      const view = screen.getByTestId("review-view");
      view.focus();
      await user.keyboard("s");
      expect(screen.getByRole("alertdialog")).toBeVisible();
      if (exit === "escape") await user.keyboard("{Escape}");
      else {
        const name = exit === "cancel" ? "Keep reading" : "Reveal suggestions";
        await user.click(screen.getByRole("button", { name }));
      }
      await waitFor(() => expect(view).toHaveFocus());
      if (exit === "confirm") {
        await user.keyboard("a");
        expect(mutations.calls).toContainEqual([
          "reviewFindings:decide",
          expect.objectContaining({ decision: "accept" }),
        ]);
      } else {
        await user.keyboard("j");
        expect(screen.getByRole("heading", { name: "Case s1" })).toBeVisible();
      }
    },
  );

  it("keeps the blind sample in session order across rows, reading and shortcuts", async () => {
    state.queue = {
      total: 3,
      items: [
        item("s3", "failed", { kind: "group", groupSize: 4, groupIndex: 0 }),
        item("s1", "passed", { kind: "same_case" }),
        item("s2", "passed", { kind: "random" }),
      ],
    };
    const user = userEvent.setup();
    render(<ReviewView runId="r1" blind />);
    expect(screen.getAllByTestId(/^queue-row-/).map((row) => row.dataset.testid))
      .toEqual(["queue-row-s1", "queue-row-s2", "queue-row-s3"]);
    await user.click(screen.getByTestId("start-reading"));
    for (const id of ["s1", "s2", "s3"]) {
      expect(screen.getByRole("heading", { name: `Case ${id}` })).toBeVisible();
      expect(screen.getByTestId(`queue-row-${id}`)).toHaveAttribute("aria-current", "true");
      await user.keyboard("j");
    }
    await user.keyboard("k");
    expect(screen.getByRole("heading", { name: "Case s2" })).toBeVisible();
  });

  it.each(["button", "shortcut"])("requires an explicit reveal before blind Sort via %s", async (via) => {
    const user = userEvent.setup();
    render(<ReviewView runId="r1" blind />);
    const sort = async () => {
      if (via === "button") await user.click(screen.getByRole("button", { name: /Sort your notes/ }));
      else {
        screen.getByTestId("review-view").focus();
        await user.keyboard("s");
      }
      expect(screen.queryByText(suggestion.title)).toBeNull();
      expect(screen.queryByTestId("sort-progress")).toBeNull();
    };
    await sort();
    await user.click(screen.getByRole("button", { name: "Keep reading" }));
    expect(screen.getByTestId("start-reading")).toBeVisible();
    await sort();
    await user.click(screen.getByRole("button", { name: "Reveal suggestions" }));
    expect(screen.getByText(suggestion.title)).toBeVisible();
  });

  it("groups the queue by reason and counts progress", () => {
    render(<ReviewView runId="r1" />);
    expect(screen.getByRole("region", { name: "Failed, from each group" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Passed, same cases" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Picked at random" })).toBeTruthy();
    expect(screen.getByTestId("progress").textContent).toBe("0 of 3 read, 0 with notes");
    expect(screen.getByTestId("how-it-works").textContent).toContain(
      "It picked 3 sessions. 1 is a failure from 1 group of similar failures, the most typical first. 1 passed the same cases. 1 is picked at random from the whole run.",
    );
  });

  it("says why failed sessions are spread when the run has no groups", () => {
    state.queue = {
      total: 2,
      items: [
        item("s1", "failed", { kind: "spread" }),
        item("s2", "passed", { kind: "random" }),
      ],
    };
    render(<ReviewView runId="r1" />);
    expect(screen.getByRole("region", { name: "Failed, spread across cases" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Failed, from each group" })).toBeNull();
    const how = screen.getByTestId("how-it-works").textContent;
    expect(how).toContain("1 is a failure spread across cases, because this run's failures are not grouped yet.");
    expect(how).not.toContain("passed the same cases");
  });

  it("says when the run has no sessions", () => {
    state.queue = { total: 0, items: [] };
    render(<ReviewView runId="r1" />);
    expect(screen.getByText("This run has no sessions to review")).toBeTruthy();
  });

  it("writes a note and keeps the guess hidden until one exists", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ReviewView runId="r1" />);
    await user.click(screen.getByTestId("queue-row-s1"));
    expect(screen.getByTestId("guess-hidden")).toBeTruthy();
    expect(screen.queryByTestId("guess")).toBeNull();
    await user.click(screen.getByTestId("add-note"));
    await user.type(screen.getByLabelText("Note"), "Wrong date");
    await user.click(screen.getByTestId("save-note"));
    await waitFor(() =>
      expect(mutations.calls).toContainEqual([
        "sessionNotes:add",
        { sessionId: "s1", kind: "note", anchor: { kind: "session" }, body: "Wrong date" },
      ]),
    );
    state.notes = [
      { _id: "n1", sessionId: "s1", authorUserId: "ana", kind: "note", anchor: { kind: "session" }, body: "Wrong date", createdAt: 1 },
    ];
    rerender(<ReviewView runId="r1" />);
    expect(screen.getByTestId("guess").textContent).toContain("Accept both spellings.");
  });

  it("keeps the draft when the note doesn't save, and closes it once it does", async () => {
    const user = userEvent.setup();
    mutations.fail.add("sessionNotes:add");
    render(<ReviewView runId="r1" />);
    await user.click(screen.getByTestId("queue-row-s1"));
    await user.click(screen.getByTestId("add-note"));
    await user.type(screen.getByLabelText("Note"), "Wrong date");
    await user.click(screen.getByTestId("save-note"));
    expect(await screen.findByText("Couldn't save the note")).toBeTruthy();
    expect((screen.getByLabelText("Note") as HTMLTextAreaElement).value).toBe("Wrong date");
    mutations.fail.clear();
    await user.click(screen.getByTestId("save-note"));
    await waitFor(() => expect(screen.queryByTestId("composer")).toBeNull());
    expect(mutations.calls.filter(([name]) => name === "sessionNotes:add")).toHaveLength(2);
  });

  it("takes no edits while a note saves, and takes them again if it fails", async () => {
    const user = userEvent.setup();
    let release = () => {};
    mutations.hold = new Promise<void>((resolve) => (release = resolve));
    mutations.fail.add("sessionNotes:add");
    render(<ReviewView runId="r1" />);
    await user.click(screen.getByTestId("queue-row-s1"));
    await user.click(screen.getByTestId("add-note"));
    const note = screen.getByLabelText("Note") as HTMLTextAreaElement;
    await user.type(note, "Wrong date{Enter}");
    await user.type(note, " in turn 2");
    expect(note.value).toBe("Wrong date");
    expect(screen.getByRole("button", { name: "Missing step" })).toHaveProperty("disabled", true);
    release();
    expect(await screen.findByText("Couldn't save the note")).toBeTruthy();
    await user.type(note, " in turn 2");
    expect(note.value).toBe("Wrong date in turn 2");
  });

  it("leaves another session's draft open when an earlier save ends late", async () => {
    const user = userEvent.setup();
    let release = () => {};
    mutations.hold = new Promise<void>((resolve) => (release = resolve));
    render(<ReviewView runId="r1" />);
    await user.click(screen.getByTestId("queue-row-s1"));
    await user.click(screen.getByTestId("add-note"));
    await user.type(screen.getByLabelText("Note"), "Wrong date");
    await user.click(screen.getByTestId("save-note"));
    await user.click(screen.getByTestId("queue-row-s2"));
    await user.click(screen.getByTestId("add-note"));
    await user.type(screen.getByLabelText("Note"), "Second");
    release();
    await waitFor(() =>
      expect(mutations.calls.filter(([name]) => name === "sessionNotes:add")).toHaveLength(1),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((screen.getByLabelText("Note") as HTMLTextAreaElement).value).toBe("Second");
  });

  it("shows an agent's empty note as nothing to note, apart from the member's own", async () => {
    const user = userEvent.setup();
    state.notes = [
      { _id: "n1", sessionId: "s1", authorUserId: "ana", kind: "suggested", anchor: { kind: "session" }, body: "", createdAt: 1 },
    ];
    render(<ReviewView runId="r1" />);
    await user.click(screen.getByTestId("queue-row-s1"));
    const note = screen.getByTestId("note-item");
    expect(within(note).getByText("Agent")).toBeTruthy();
    expect(within(note).getByText("Nothing to note.")).toBeTruthy();
    expect(screen.getByTestId("guess-hidden")).toBeTruthy();
  });

  it("shows each note's author, and counts a session read only from your own notes", async () => {
    const user = userEvent.setup();
    state.notes = [
      { _id: "n1", sessionId: "s1", authorUserId: "ben", kind: "note", anchor: { kind: "session" }, body: "Wrong date", createdAt: 1 },
      { _id: "n2", sessionId: "s2", authorUserId: "ben", kind: "nothing_to_note", anchor: { kind: "session" }, body: "", createdAt: 2 },
      { _id: "n3", sessionId: "s3", authorUserId: "ana", kind: "nothing_to_note", anchor: { kind: "session" }, body: "", createdAt: 3 },
    ];
    const { rerender } = render(<ReviewView runId="r1" projectId="p1" />);
    expect(screen.getByTestId("progress").textContent).toBe("1 of 3 read, 0 with notes");
    expect(screen.getByLabelText("Not read yet", { selector: "[data-testid=queue-row-s1] *" })).toBeTruthy();
    await user.click(screen.getByTestId("queue-row-s1"));
    expect(within(screen.getByTestId("note-item")).getByTestId("note-author").textContent).toBe("Ben Ito");
    // Ben's note doesn't unlock MCPJam's guess for Ana.
    expect(screen.getByTestId("guess-hidden")).toBeTruthy();
    await user.click(screen.getByTestId("queue-row-s3"));
    expect(within(screen.getByTestId("note-item")).getByTestId("note-author").textContent).toBe("You");

    // Ben sees the same notes the other way round.
    state.me = { _id: "ben" };
    rerender(<ReviewView runId="r1" projectId="p1" />);
    expect(screen.getByTestId("progress").textContent).toBe("2 of 3 read, 1 with notes");
    expect(within(screen.getByTestId("note-item")).getByTestId("note-author").textContent).toBe("Ana Ruiz");
  });

  it("accepts the card that shows as focused by keyboard, before any card is moved to", async () => {
    const user = userEvent.setup();
    render(<ReviewView runId="r1" />);
    await user.click(screen.getByRole("button", { name: /Sort your notes/ }));
    await user.keyboard("w");
    await user.keyboard("a");
    await waitFor(() =>
      expect(mutations.calls).toContainEqual([
        "reviewFindings:decide",
        {
          suggestion: { runKind: "eval", runId: "r1", id: "sg1" },
          decision: "accept",
          fixIn: "server",
        },
      ]),
    );
  });

  it("accepts a suggestion with where the fix belongs", async () => {
    const user = userEvent.setup();
    render(<ReviewView runId="r1" />);
    await user.click(screen.getByRole("button", { name: /Sort your notes/ }));
    const card = screen.getByTestId("sort-suggestion:sg1");
    await user.click(within(card).getByRole("button", { name: /Accept/ }));
    await waitFor(() =>
      expect(mutations.calls).toContainEqual([
        "reviewFindings:decide",
        {
          suggestion: { runKind: "eval", runId: "r1", id: "sg1" },
          decision: "accept",
          fixIn: "unknown",
        },
      ]),
    );
  });
});

describe("Preview comparison", () => {
  async function compare(matches: unknown, preview = true) {
    const user = userEvent.setup();
    state.found = { suggestions: [], findings: [] };
    state.matches = matches;
    const note = {
      _id: "n1",
      authorUserId: "ana",
      sessionId: "s1",
      kind: "note",
      body: "Repeated lookup",
      anchor: { kind: "session" },
    };
    state.notes = [note, { ...note, _id: "n2", body: "Different problem" }];
    render(
      <ReviewView
        runId="r1"
        projectId="p1"
        blind={preview}
        preview={preview}
      />,
    );
    expect(screen.queryByText("Find similar sessions")).toBeNull();
    await user.click(screen.getByRole("button", { name: /Sort your notes/ }));
    if (preview) await user.click(screen.getByText("Reveal suggestions"));
    await user.click(screen.getByLabelText("Include note: Repeated lookup"));
    await user.type(screen.getByLabelText("Finding name"), "Extra calls");
    if (preview) await user.click(screen.getByText("Find similar sessions"));
    return user;
  }

  it("only submits confirmed current sessions, even when keeping earlier passes", async () => {
    const pass = {
      ...item("s2", "passed", "lookup: 3 recorded calls"),
      toolCalls: ["lookup", "lookup", "lookup"],
      runNumber: 2,
      runId: "r1",
      prompt: "Find order",
    };
    const user = await compare({
      current: [pass, { ...pass, sessionId: "s3", caseTitle: "Other" }],
      previous: [{ ...pass, sessionId: "past", runId: "r0", runNumber: 1 }],
      partial: true,
    });
    expect(screen.getByText(/Partial results/)).toBeVisible();
    await user.click(screen.getAllByText("Inspect session")[0]);
    expect(await screen.findByTestId("trace")).toBeVisible();
    await user.click(screen.getAllByText("Dismiss")[1]);
    await user.click(screen.getByText("Include"));
    await user.click(screen.getByText("Keep for comparison"));
    await user.click(screen.getByText("Add as a finding"));
    expect(mutations.calls[0]).toEqual([
      "reviewFindings:propose",
      {
        runKind: "eval",
        runId: "r1",
        findings: [
          { title: "Extra calls", noteIds: ["n1"], sessionIds: ["s2"] },
        ],
      },
    ]);
  });

  it.each([true, false])(
    "keeps only explicit choices after switching notes (also include: %s)",
    async (alsoInclude) => {
      const user = await compare({
        current: [
          {
            ...item("s2", "passed", "Same test case"),
            runId: "r1",
            toolCalls: [],
          },
        ],
        previous: [],
        partial: false,
      });
      await user.click(screen.getByText("Include"));
      await user.click(
        screen.getByLabelText("Include note: Different problem"),
      );
      await user.click(screen.getByText("Find similar sessions"));
      expect(screen.getByText("1 session included")).toBeVisible();
      if (alsoInclude) await user.click(screen.getByText("Include"));
      await user.click(screen.getByLabelText("Include note: Repeated lookup"));
      expect(!!screen.queryByText("1 session included")).toBe(alsoInclude);
      await user.click(screen.getByText("Add as a finding"));
      expect(mutations.calls[0][1]).toEqual({
        runKind: "eval",
        runId: "r1",
        findings: [
          {
            title: "Extra calls",
            noteIds: ["n2"],
            ...(alsoInclude ? { sessionIds: ["s2"] } : {}),
          },
        ],
      });
    },
  );

  it.each([true, false])(
    "keeps included evidence on close unless cleared (clear: %s)",
    async (clear) => {
      const user = await compare({
        current: [
          { ...item("s2", "passed", "Same test case"), runId: "r1", toolCalls: [] },
        ],
        previous: [],
        partial: false,
      });
      await user.click(screen.getByText("Include"));
      await user.click(screen.getByText("Close comparison"));
      expect(screen.getByText("1 session included")).toBeVisible();
      if (clear) await user.click(screen.getByText("Clear selections"));
      await user.click(screen.getByText("Add as a finding"));
      expect(mutations.calls[0][1]).toEqual({
        runKind: "eval",
        runId: "r1",
        findings: [
          {
            title: "Extra calls",
            noteIds: ["n1"],
            ...(clear ? {} : { sessionIds: ["s2"] }),
          },
        ],
      });
    },
  );

  it("still creates a manual finding without matches or AI analysis", async () => {
    const user = await compare({ current: [], previous: [], partial: false });
    expect(screen.getByText(/No matches/)).toBeVisible();
    await user.click(screen.getByText("Add as a finding"));
    expect(mutations.calls[0][1]).toMatchObject({
      findings: [{ title: "Extra calls", noteIds: ["n1"] }],
    });
  });

  it("leaves ordinary sorting alone", async () => {
    await compare(undefined, false);
    expect(screen.queryByText("Find similar sessions")).toBeNull();
  });
});
