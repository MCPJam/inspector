/**
 * One report: loading and missing, the search as it runs, the steps without
 * a checkpoint, and cancelling. Checkpoints 1 and 2 have their own files.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AT,
  MEMBERS,
  NOTES_SERVER,
  PROJECT_ID,
  SOURCES,
  after,
  answer,
  at,
  postedBody,
  view,
} from "./report-fixtures";
import type { ReportSource } from "../report-api";

const data: Record<string, unknown> = {};
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useQuery: (ref: never, args: unknown) =>
    args === "skip" ? undefined : data[getFunctionName(ref)],
}));

const state = vi.hoisted(() => ({ navigate: vi.fn(), authFetch: vi.fn() }));
vi.mock("@/lib/app-navigation", async (orig) => ({
  ...(await orig<object>()),
  useAppNavigate: () => state.navigate,
}));
vi.mock("@/lib/session-token", () => ({ authFetch: state.authFetch }));
vi.mock("@/hooks/use-task-owner-id", () => ({
  useTaskOwnerId: () => "user_ada",
}));
vi.mock("@/hooks/useProjects", async (orig) => ({
  ...(await orig<object>()),
  useProjectMembers: () => ({ members: MEMBERS }),
}));

import { ReportPage } from "../ReportPage";

function show(report: unknown) {
  data["reports:get"] = report;
  return render(<ReportPage reportId="rep_1" projectId={PROJECT_ID} />);
}

beforeEach(() => {
  for (const key of Object.keys(data)) delete data[key];
  data["servers:getProjectServers"] = [NOTES_SERVER];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(after(5));
});

describe("ReportPage", () => {
  it("shows a loading state", () => {
    show(undefined);
    expect(
      screen.getByRole("status", { name: "Loading report" }),
    ).toBeInTheDocument();
  });

  it("says when the report doesn't exist, with a way back", async () => {
    show(null);
    expect(screen.getByText("Report not found")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Back to reports" }),
    );
    expect(state.navigate).toHaveBeenCalledWith("/reports");
  });

  it("names the server, the product and who started it", () => {
    show(at.inventoryReview());
    const header = screen.getByRole("heading", { level: 1 });
    expect(header).toHaveTextContent("Acme Notes MCP, Dec 4, 2026");
    expect(
      screen.getByText("Started by Ada Park at 15:00"),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Needs review")[0]).toBeInTheDocument();
    expect(screen.getAllByText("Checkpoint 1 of 3")[0]).toBeInTheDocument();
  });

  it("links contents only to sections on the page", () => {
    show(at.inventoryReview());
    const contents = within(
      screen.getByRole("navigation", { name: "Report contents" }),
    );
    expect(contents.getByRole("link", { name: /Coverage/ })).toHaveAttribute(
      "href",
      "#report-section-6",
    );
    expect(contents.queryByRole("link", { name: /Key findings/ })).toBeNull();
    expect(contents.getAllByText("Waiting")).toHaveLength(10);
  });
});

describe("the coverage search", () => {
  it("shows time used and links as they're read", () => {
    const { rerender } = show(view({ step: "coverage", sources: [] }));
    expect(
      screen.getByText(/The search stops at 15 seconds\.$/),
    ).toBeInTheDocument();
    expect(screen.getByText("5 s of 15 s")).toBeInTheDocument();
    expect(
      screen.getByText("No links yet. They appear here as they're read."),
    ).toBeInTheDocument();
    expect(screen.getByTestId("now-card")).toHaveTextContent(
      /Reading the product's website/,
    );

    data["reports:get"] = view({ step: "coverage", sources: SOURCES });
    rerender(<ReportPage reportId="rep_1" projectId={PROJECT_ID} />);
    const progress = within(screen.getByTestId("search-progress"));
    expect(progress.getByText("2 of 3 read")).toBeInTheDocument();
    expect(progress.getByText("Search your notes")).toBeInTheDocument();
    expect(progress.getByText("Not read")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("step-list")).getByText(/2 pages read so far/),
    ).toBeInTheDocument();
  });

  it("labels each link read, couldn't read or not read", () => {
    const unreadable: ReportSource = {
      sourceId: "src_pricing",
      url: "https://acme-notes.example/pricing",
      title: null,
      status: "unreadable",
      readAt: null,
    };
    show(
      view({
        step: "coverage",
        sources: [SOURCES[0], unreadable, SOURCES[2]],
      }),
    );
    const rows = within(screen.getByTestId("search-progress"))
      .getAllByRole("row")
      .slice(1);
    expect(rows.map((row) => row.dataset.sourceState)).toEqual([
      "read",
      "unreadable",
      "not_read",
    ]);
    expect(rows[0]).toHaveTextContent("Read 15:00");
    expect(rows[1]).toHaveTextContent("Couldn't read");
    expect(rows[2]).toHaveTextContent("Not read");
  });

  it("says it is finishing once the time is up", () => {
    vi.setSystemTime(after(20));
    show(view({ step: "coverage", sources: SOURCES.slice(0, 1) }));
    expect(screen.getByText("Finishing the search")).toBeInTheDocument();
  });
});

describe("steps without a checkpoint", () => {
  it("says goals are being drafted", () => {
    show(at.generation());
    expect(screen.getByTestId("now-card")).toHaveTextContent(
      /Drafting personas and goals/,
    );
    expect(
      within(screen.getByTestId("step-list")).getByText(
        "Approved by Ben Ortiz, 15:02",
      ),
    ).toBeInTheDocument();
  });

  it("opens the published reader and its version history", () => {
    show(at.later("published"));
    expect(
      screen.getByRole("region", { name: "Version history" }),
    ).toBeVisible();
    expect(screen.getByText("Loading the report.")).toBeVisible();
  });

  it("starts a new draft from the reviewed version without starting new runs", async () => {
    data["reports:listVersions"] = [
      {
        reportId: "rep_1",
        version: 2,
        status: "published",
        publishedAt: AT,
        createdAt: AT,
        documentUrl: null,
        pdfUrl: null,
        sha256: null,
      },
    ];
    state.authFetch.mockResolvedValue(answer(at.later("drafting")));
    show(at.later("published", { latestVersion: 2 }));
    await userEvent.click(
      screen.getByRole("button", { name: "Re-draft report" }),
    );
    expect(postedBody(state.authFetch.mock.calls)).toEqual({
      step: "published",
      action: "redraft",
      version: 2,
    });
  });

  it("says why a report stopped, without a cancel button", () => {
    show(
      view({
        step: "failed",
        failure: {
          step: "generation",
          reason: "Drafting failed after 3 tries.",
          at: AT,
        },
      }),
    );
    expect(screen.getByTestId("now-card")).toHaveTextContent(
      "The report stoppedDrafting failed after 3 tries. Start a new report to try again.",
    );
    expect(screen.queryByTestId("cancel-report")).toBeNull();
  });

  it("names who cancelled a report", () => {
    show(
      view({
        step: "cancelled",
        cancellation: {
          step: "goals_review",
          cancelledBy: "user_ben",
          cancelledAt: AT,
        },
      }),
    );
    expect(
      screen.getByText("Ben Ortiz cancelled this report"),
    ).toBeInTheDocument();
  });
});

describe("cancelling", () => {
  it("cancels at the report's step, and shows a failure in the dialog", async () => {
    state.authFetch
      .mockImplementationOnce(async () =>
        answer({ code: "conflict", message: "The report moved on." }, 409),
      )
      .mockImplementationOnce(async () => answer(view({ step: "cancelled" })));
    show(at.generation());
    await userEvent.click(screen.getByTestId("cancel-report"));
    const dialog = within(screen.getByRole("alertdialog"));
    expect(dialog.getByText("Cancel this report?")).toBeInTheDocument();

    await userEvent.click(
      dialog.getByRole("button", { name: "Cancel report" }),
    );
    expect(
      await dialog.findByText("Couldn't cancel the report. Try again."),
    ).toBeInTheDocument();
    expect(dialog.getByText("The report moved on.")).toBeInTheDocument();
    expect(postedBody(state.authFetch.mock.calls)).toEqual({
      step: "generation",
      action: "cancel",
    });

    await userEvent.click(
      dialog.getByRole("button", { name: "Cancel report" }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });
});
