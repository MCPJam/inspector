/**
 * Checkpoint 3: the draft under the decisions it needs, and the card that
 * publishes it or, after too many disagreements, re-drafts it.
 */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { acmeNotesDraft } from "@/shared/__fixtures__/evaluation-report";
import type { ReportVersion } from "../report-version-api";
import {
  MEMBERS,
  NOTES_SERVER,
  PROJECT_ID,
  after,
  answer,
  at,
  postedBody,
} from "./report-fixtures";

const data: Record<string, unknown> = {};
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useQuery: (ref: never, args: unknown) =>
    args === "skip" ? undefined : data[getFunctionName(ref)],
}));

const state = vi.hoisted(() => ({
  you: "user_ada",
  navigate: vi.fn(),
  authFetch: vi.fn(),
  fetchArtifact: vi.fn<(url: string) => Promise<Response>>(),
}));
vi.mock("@/lib/app-navigation", async (orig) => ({
  ...(await orig<object>()),
  useAppNavigate: () => state.navigate,
}));
vi.mock("@/lib/artifact-urls", async (orig) => ({
  ...(await orig<object>()),
  fetchArtifact: state.fetchArtifact,
}));
vi.mock("@/lib/session-token", () => ({ authFetch: state.authFetch }));
vi.mock("@/hooks/use-task-owner-id", () => ({
  useTaskOwnerId: () => state.you,
}));
vi.mock("@/hooks/useProjects", async (orig) => ({
  ...(await orig<object>()),
  useProjectMembers: () => ({ members: MEMBERS }),
}));

import { ReportPage } from "../ReportPage";

/** Each render names its own draft, so no document is read from an earlier test. */
let drafts = 0;
function draftVersion(): ReportVersion {
  drafts += 1;
  return {
    reportId: "rep_1",
    version: drafts,
    status: "draft",
    createdAt: after(700),
    publishedAt: null,
    sha256: null,
    pdfUrl: null,
    documentUrl: `https://files.example/draft-${drafts}.json`,
  };
}

/** The draft suspends while it loads; a suspended render retries inside an awaited act. */
async function show(document = acmeNotesDraft()) {
  state.fetchArtifact.mockImplementation(async () => answer(document));
  const version = draftVersion();
  data["reports:get"] = at.later("report_review");
  data["reports:listVersions"] = [version];
  await act(async () => {
    render(<ReportPage reportId="rep_1" projectId={PROJECT_ID} />);
  });
  await screen.findByTestId("review-draft");
  return version;
}

const card = () => within(screen.getByTestId("checkpoint-3"));
const approve = () => screen.getByTestId("approve-checkpoint-3");

async function call(runId: string, label: "Agree" | "Disagree") {
  await userEvent.click(
    within(screen.getByTestId(`sample-${runId}`)).getByRole("radio", {
      name: label,
    }),
  );
}

async function flag(
  label: "Move to test-setup exclusions" | "Keep it counted",
) {
  await userEvent.click(
    within(screen.getByTestId("flagged-run-2")).getByRole("radio", {
      name: label,
    }),
  );
}

async function rate(severity: string) {
  await userEvent.click(
    within(screen.getByTestId("severity-finding-2")).getByRole("radio", {
      name: severity,
    }),
  );
}

beforeEach(() => {
  for (const key of Object.keys(data)) delete data[key];
  state.you = "user_ada";
  state.navigate.mockReset();
  state.authFetch.mockReset();
  state.authFetch.mockImplementation(async () => answer(at.later("published")));
  state.fetchArtifact.mockReset();
  data["servers:getProjectServers"] = [NOTES_SERVER];
});

describe("checkpoint 3", () => {
  it("shows the newest draft under the decisions it needs", async () => {
    const version = await show();
    expect(state.fetchArtifact).toHaveBeenCalledWith(version.documentUrl);
    expect(
      screen.getByRole("heading", { level: 2, name: "Review the draft" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /Key findings/ }),
    ).toBeInTheDocument();

    const sample = within(screen.getByTestId("sample-run-1"));
    expect(sample.getByText("Create a meeting note")).toBeInTheDocument();
    expect(
      sample.getByText("Test Client A, as Team writer"),
    ).toBeInTheDocument();
    expect(sample.getByText("Passed.")).toBeInTheDocument();
    expect(
      sample.getByText("The note exists with the agreed title."),
    ).toBeInTheDocument();
    expect(
      sample.getByRole("link", { name: "Open the session" }),
    ).toHaveAttribute("href", expect.stringContaining("session_run-1"));
    expect(
      within(screen.getByTestId("flagged-run-2")).getByText(
        "Renamed a note it didn't create.",
      ),
    ).toBeInTheDocument();

    expect(card().getByText("Answer 2 sampled verdicts")).toBeInTheDocument();
    expect(
      card().getByText("Keep or exclude 1 flagged session"),
    ).toBeInTheDocument();
    expect(
      card().getByText("Set a severity for 1 finding"),
    ).toBeInTheDocument();
    expect(approve()).toBeDisabled();
    expect(card().getByText("Answer 2 sampled verdicts.")).toBeInTheDocument();
  });

  it("publishes with no disagreement", async () => {
    const version = await show();
    await call("run-1", "Agree");
    await call("run-2", "Agree");
    await flag("Keep it counted");
    await rate("Medium");
    expect(approve()).toBeEnabled();
    expect(screen.queryByTestId("redraft")).toBeNull();

    await userEvent.click(approve());
    await waitFor(() => expect(state.authFetch).toHaveBeenCalledTimes(1));
    expect(state.authFetch.mock.calls[0]?.[0]).toBe(
      `/api/v1/projects/${PROJECT_ID}/reports/rep_1/continue`,
    );
    expect(postedBody(state.authFetch.mock.calls)).toEqual({
      step: "report_review",
      version: version.version,
      action: "approve",
      review: {
        verdicts: [
          { runId: "run-1", agrees: true },
          { runId: "run-2", agrees: true },
        ],
        severities: [{ findingId: "finding-2", severity: "Medium" }],
      },
    });
  });

  it("publishes with one disagreement and its note", async () => {
    await show();
    await call("run-1", "Agree");
    await call("run-2", "Disagree");
    await userEvent.type(
      screen.getByRole("textbox", {
        name: "Note on Create a meeting note, Test Client B",
      }),
      "  The note landed in the wrong folder.  ",
    );
    await flag("Keep it counted");
    await rate("Low");
    expect(
      screen.getByText("2 of 2 answered, 1 you disagree with."),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("redraft")).toBeNull();

    await userEvent.click(approve());
    await waitFor(() => expect(state.authFetch).toHaveBeenCalledTimes(1));
    expect(postedBody(state.authFetch.mock.calls)).toMatchObject({
      review: {
        verdicts: [
          { runId: "run-1", agrees: true },
          {
            runId: "run-2",
            agrees: false,
            note: "The note landed in the wrong folder.",
          },
        ],
      },
    });
  });

  it("blocks publishing at two disagreements and offers Re-draft", async () => {
    const version = await show();
    await call("run-1", "Disagree");
    await call("run-2", "Disagree");
    await flag("Move to test-setup exclusions");
    await rate("High");
    expect(approve()).toBeDisabled();
    expect(
      card().getByText(
        "With 2 or more disagreements, this draft can't be published. Re-draft it instead.",
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("redraft")).getByText(
        "You disagree with 2 sampled verdicts",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/regrade/i)).toBeNull();

    await userEvent.click(card().getByRole("button", { name: "Re-draft" }));
    await waitFor(() => expect(state.authFetch).toHaveBeenCalledTimes(1));
    expect(postedBody(state.authFetch.mock.calls)).toEqual({
      step: "report_review",
      version: version.version,
      action: "redraft",
      review: {
        exclusions: [
          {
            runId: "run-2",
            category: "test_setup",
            reason: "Renamed a note it didn't create.",
          },
        ],
        severities: [{ findingId: "finding-2", severity: "High" }],
      },
    });
  });

  it("moves a flagged session to test-setup exclusions", async () => {
    await show();
    await flag("Move to test-setup exclusions");
    expect(
      within(screen.getByTestId("flagged-run-2")).getByText(
        /Moved to test-setup exclusions/,
      ),
    ).toBeInTheDocument();
    expect(card().getByRole("button", { name: "Re-draft" })).toBeEnabled();
    await call("run-1", "Agree");
    await call("run-2", "Agree");
    await rate("Info");

    await userEvent.click(approve());
    await waitFor(() => expect(state.authFetch).toHaveBeenCalledTimes(1));
    expect(postedBody(state.authFetch.mock.calls)).toMatchObject({
      review: {
        exclusions: [
          {
            runId: "run-2",
            category: "test_setup",
            reason: "Renamed a note it didn't create.",
          },
        ],
      },
    });
  });

  it("won't publish while a finding has no severity", async () => {
    await show();
    await call("run-1", "Agree");
    await call("run-2", "Agree");
    await flag("Keep it counted");
    expect(approve()).toBeDisabled();
    expect(
      card().getByText("Set a severity for 1 finding."),
    ).toBeInTheDocument();
    await rate("Medium");
    expect(approve()).toBeEnabled();
  });

  it("offers Critical only in the reviewer's severity control", async () => {
    await show();
    const unrated = within(screen.getByTestId("severity-finding-2"));
    expect(
      unrated.getAllByRole("radio").map((option) => option.textContent),
    ).toEqual(["Critical", "High", "Medium", "Low", "Info"]);
    // A severity the draft set has no control: only a reviewer rates.
    expect(screen.queryByTestId("severity-finding-1")).toBeNull();
    expect(
      screen.queryByRole("group", {
        name: "Severity of Agents leave out the folder",
      }),
    ).toBeNull();
    await rate("Critical");
    expect(
      within(screen.getByTestId("severity-finding-2")).getByText(
        /Critical severity/,
      ),
    ).toBeInTheDocument();
  });

  it("asks nothing of a draft with no review record", async () => {
    const document = acmeNotesDraft();
    document.review = null;
    document.findings[1].severity = "Low";
    const version = await show(document);
    expect(
      screen.getByText(
        "Nothing in this draft needs a decision. Read it below, then approve and publish it.",
      ),
    ).toBeInTheDocument();
    expect(approve()).toBeEnabled();
    await userEvent.click(approve());
    await waitFor(() => expect(state.authFetch).toHaveBeenCalledTimes(1));
    expect(postedBody(state.authFetch.mock.calls)).toEqual({
      step: "report_review",
      version: version.version,
      action: "approve",
    });
  });
});

describe("a refused or failed review", () => {
  async function answerAll() {
    await call("run-1", "Agree");
    await call("run-2", "Agree");
    await flag("Keep it counted");
    await rate("Medium");
  }

  it("shows why publishing was refused, without Retry", async () => {
    state.authFetch.mockImplementation(async () =>
      answer(
        { code: "conflict", message: "Checkpoint 3 was already approved." },
        409,
      ),
    );
    await show();
    await answerAll();
    await userEvent.click(approve());
    expect(
      await card().findByText("Couldn't publish the report"),
    ).toBeInTheDocument();
    expect(
      card().getByText("Checkpoint 3 was already approved."),
    ).toBeInTheDocument();
    expect(card().queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("offers Retry when MCPJam didn't answer", async () => {
    state.authFetch
      .mockImplementationOnce(async () => {
        throw new TypeError("Failed to fetch");
      })
      .mockImplementationOnce(async () => answer(at.later("published")));
    await show();
    await answerAll();
    await userEvent.click(approve());
    await userEvent.click(await card().findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(state.authFetch).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(card().queryByText("Couldn't publish the report")).toBeNull(),
    );
  });

  it("shows why a re-draft was refused", async () => {
    state.authFetch.mockImplementation(async () =>
      answer(
        { code: "conflict", message: "The report is already drafting." },
        409,
      ),
    );
    await show();
    await call("run-1", "Disagree");
    await call("run-2", "Disagree");
    await userEvent.click(card().getByRole("button", { name: "Re-draft" }));
    expect(
      await card().findByText("Couldn't re-draft the report"),
    ).toBeInTheDocument();
    expect(
      card().getByText("The report is already drafting."),
    ).toBeInTheDocument();
    expect(card().queryByRole("button", { name: "Retry" })).toBeNull();
  });
});

describe("loading the draft", () => {
  it("waits for the version list", async () => {
    data["reports:get"] = at.later("report_review");
    render(<ReportPage reportId="rep_1" projectId={PROJECT_ID} />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading the draft.");
    expect(approve()).toBeDisabled();
    expect(
      card().getByText("Publishing opens once the draft loads."),
    ).toBeInTheDocument();
  });

  it("says when the draft file can't be read, and tries again", async () => {
    const version = draftVersion();
    data["reports:get"] = at.later("report_review");
    data["reports:listVersions"] = [version];
    state.fetchArtifact
      .mockImplementationOnce(async () => new Response("", { status: 500 }))
      .mockImplementation(async () => answer(acmeNotesDraft()));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await act(async () => {
        render(<ReportPage reportId="rep_1" projectId={PROJECT_ID} />);
      });
      const failure = within(await screen.findByTestId("draft-load-failure"));
      expect(failure.getByText("Couldn't load the draft")).toBeInTheDocument();
      expect(
        failure.getByText("MCPJam didn't return the file. Try again."),
      ).toBeInTheDocument();
      await act(async () => {
        await userEvent.click(
          failure.getByRole("button", { name: "Try again" }),
        );
      });
      expect(await screen.findByTestId("review-draft")).toBeInTheDocument();
      expect(state.fetchArtifact).toHaveBeenCalledTimes(2);
    } finally {
      errors.mockRestore();
    }
  });
});
