import type { ReactNode } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { acmeNotesReport } from "@/shared/__fixtures__/evaluation-report";
import { ReportReader, ReportReaderView } from "../ReportReader";
import { reportLinkPath } from "../report-links";
import type { ReportVersion } from "../report-version-api";

const artifacts = vi.hoisted(() => ({
  fetchArtifact: vi.fn<(url: string) => Promise<Response>>(),
  versions:
    vi.fn<
      (
        _name: string,
        args: "skip" | { reportId: string; beforeVersion?: number },
      ) => ReportVersion[] | undefined
    >(),
}));
vi.mock("@/lib/artifact-urls", () => ({
  fetchArtifact: artifacts.fetchArtifact,
  useArtifactQuery: artifacts.versions,
}));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard: async () => true }));

const DAY = 86_400_000;
const T = 1_765_360_000_000;

/** Each call names its own report, so no document is read from an earlier test. */
let nextReport = 0;
function version(n: number, overrides: Partial<ReportVersion> = {}) {
  nextReport += 1;
  return {
    reportId: `report-${nextReport}`,
    version: n,
    status: "published",
    createdAt: T + n * DAY,
    publishedAt: T + n * DAY,
    sha256: null,
    pdfUrl: null,
    documentUrl: `https://files.example/version-${n}.json`,
    ...overrides,
  } satisfies ReportVersion;
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

/**
 * The document suspends while it loads. A suspended render only retries
 * inside an awaited act in tests, so every step that loads one goes
 * through this.
 */
async function settle(step: () => void | Promise<void>) {
  await act(async () => {
    await step();
  });
}

const PROJECT = "k17abcdefghijklmnop";

function renderReader(
  versions: ReportVersion[] | undefined,
  toolbar?: (current: ReportVersion) => ReactNode,
) {
  return settle(() => {
    render(
      <ReportReaderView
        versions={versions}
        projectId={PROJECT}
        toolbar={toolbar}
      />,
    );
  });
}

beforeEach(() => {
  artifacts.fetchArtifact.mockReset();
  artifacts.fetchArtifact.mockImplementation(async () =>
    json(acmeNotesReport()),
  );
});

describe("ReportReaderView", () => {
  it("opens earlier pages and returns to the newest version", async () => {
    const now = [version(102), version(3)];
    const older = [version(2), version(1)];
    artifacts.versions.mockImplementation((_name, args) =>
      args === "skip" ? undefined : args.beforeVersion === 3 ? older : now,
    );
    await settle(() => {
      render(<ReportReader reportId="history" projectId={PROJECT} />);
    });
    await settle(() => {
      fireEvent.click(screen.getByRole("button", { name: "Earlier versions" }));
    });
    expect(screen.getByRole("combobox", { name: "Version" })).toHaveTextContent(
      "Version 2",
    );
    expect(artifacts.versions).toHaveBeenCalledWith("reports:listVersions", {
      reportId: "history",
      beforeVersion: 3,
    });
    await settle(() => {
      fireEvent.click(screen.getByRole("button", { name: "Read version 102" }));
    });
    expect(screen.getByRole("combobox", { name: "Version" })).toHaveTextContent(
      "Version 102",
    );
  });

  it("says it is loading until the version arrives", async () => {
    artifacts.fetchArtifact.mockReturnValueOnce(new Promise(() => {}));
    await renderReader([version(1)]);
    expect(screen.getByRole("status")).toHaveTextContent("Loading the report.");
  });

  it("reads the newest version and says when it was published", async () => {
    await renderReader([version(2), version(1)]);
    expect(
      screen.getByRole("heading", { level: 2, name: "Key findings" }),
    ).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Version" })).toHaveTextContent(
      "Version 2",
    );
    expect(screen.getByText("Published Dec 12, 2025")).toBeVisible();
    expect(artifacts.fetchArtifact).toHaveBeenCalledWith(
      "https://files.example/version-2.json",
    );
  });

  it("reads an earlier version and offers the latest", async () => {
    const user = userEvent.setup();
    await renderReader([version(2), version(1)]);
    await user.click(screen.getByRole("combobox", { name: "Version" }));
    const option = screen.getByRole("option", { name: "Version 1" });
    await settle(() => user.click(option));
    expect(screen.getByText("You're reading version 1")).toBeVisible();
    expect(artifacts.fetchArtifact).toHaveBeenLastCalledWith(
      "https://files.example/version-1.json",
    );
    expect(
      screen.getByRole("heading", { level: 2, name: "Key findings" }),
    ).toBeVisible();
    const latest = screen.getByRole("button", { name: "Read version 2" });
    await settle(() => fireEvent.click(latest));
    expect(screen.queryByText("You're reading version 1")).toBeNull();
  });

  it("names a draft as one", async () => {
    await renderReader(
      [version(1, { status: "draft", publishedAt: null })],
      (current) => <span>Tools for version {current.version}</span>,
    );
    expect(screen.getByRole("combobox", { name: "Version" })).toHaveTextContent(
      "Version 1, draft",
    );
    expect(
      screen.getByText("Drafted Dec 11, 2025, not published"),
    ).toBeVisible();
    expect(screen.getByText("Tools for version 1")).toBeVisible();
    expect(
      screen.getByRole("heading", { level: 2, name: "Methodology" }),
    ).toBeVisible();
  });

  it("says what failed and reads the version again on Try again", async () => {
    artifacts.fetchArtifact.mockResolvedValueOnce(
      new Response("gone", { status: 404 }),
    );
    await renderReader([version(1)]);
    const failure = screen.getByTestId("report-load-failure");
    expect(failure).toHaveTextContent("Couldn't load version 1");
    expect(failure).toHaveTextContent(
      "MCPJam didn't return the file. Try again.",
    );
    const retry = within(failure).getByRole("button", { name: "Try again" });
    await settle(() => fireEvent.click(retry));
    expect(
      screen.getByRole("heading", { level: 2, name: "Key findings" }),
    ).toBeVisible();
    expect(artifacts.fetchArtifact).toHaveBeenCalledTimes(2);
  });

  it("explains when a version's file is missing", async () => {
    await renderReader([version(1, { documentUrl: null })]);
    expect(screen.getByTestId("report-load-failure")).toHaveTextContent(
      "The report file is unavailable.",
    );
    expect(artifacts.fetchArtifact).not.toHaveBeenCalled();
  });

  it("refuses a document the contract doesn't accept", async () => {
    artifacts.fetchArtifact.mockResolvedValueOnce(
      json({ ...acmeNotesReport(), contractVersion: 99 }),
    );
    await renderReader([version(1)]);
    expect(screen.getByTestId("report-load-failure")).toHaveTextContent(
      "It isn't in a report format this page can read.",
    );
  });

  it("says to check the connection when the file can't be fetched", async () => {
    artifacts.fetchArtifact.mockRejectedValueOnce(new TypeError("offline"));
    await renderReader([version(1)]);
    const failure = screen.getByTestId("report-load-failure");
    expect(failure).toHaveTextContent("Check your connection, then try again.");
    expect(failure).not.toHaveTextContent("offline");
  });

  it("says so when no version exists yet", async () => {
    await renderReader([]);
    expect(
      screen.getByText(/No version of this report has been written yet/),
    ).toBeVisible();
    expect(artifacts.fetchArtifact).not.toHaveBeenCalled();
  });
});

describe("reportLinkPath", () => {
  it("opens each linked item inside the report's project", () => {
    const project = PROJECT;
    const paths = (
      [
        ["server", "srv_1"],
        ["swarm_run", "group_1"],
        ["session", "thread_1"],
        ["conformance_run", "run_1"],
        ["client", "host_1"],
        ["environment", "env_1"],
        ["goal", "goal_1"],
        ["finding", "finding_1"],
      ] as const
    ).map(([kind, id]) => reportLinkPath({ kind, id }, project));
    expect(paths.slice(0, 6).every((path) => path?.includes(project))).toBe(
      true,
    );
    expect(paths[1]).toContain("/swarms/group_1");
    expect(paths[2]).toContain("session=thread_1");
    expect(paths[3]).toContain("/conformance/runs/run_1");
    expect(paths.slice(6)).toEqual([null, null]);
  });
});
