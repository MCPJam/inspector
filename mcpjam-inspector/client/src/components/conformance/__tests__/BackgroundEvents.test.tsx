import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { BackgroundEvents, type BackgroundDetail } from "../BackgroundEvents";

const { stop, read } = vi.hoisted(() => ({ stop: vi.fn(), read: vi.fn() }));
vi.mock("convex/react", () => ({ useMutation: () => stop }));
vi.mock("@/lib/artifact-urls", () => ({ fetchArtifact: read }));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn() } }));

it("reloads changed Events results, keeps the row open and sends Stop only on click", async () => {
  const summary = {
    score: 50,
    applicable: 2,
    passed: 1,
    failed: 0,
    couldNotRun: 1,
    outcome: "incomplete" as const,
  };
  const detail: BackgroundDetail = {
    status: "running",
    ...summary,
    reports: [
      {
        suiteKind: "events",
        status: "running",
        revision: "1",
        reportUrl: "/one",
        incompleteReason: null,
        ...summary,
      },
    ],
  };
  read.mockImplementation(async (url: string) => ({
    ok: true,
    json: async () => ({
      groups: [
        {
          cases: [
            {
              id: "ping",
              title: url === "/one" ? "First result" : "Updated result",
              status: "passed",
            },
          ],
        },
      ],
    }),
  }));
  const view = render(<BackgroundEvents runId="shared" detail={detail} />);
  expect(await screen.findByText("First result")).toBeVisible();
  const changed = {
    ...detail,
    reports: [{ ...detail.reports[0]!, revision: "2", reportUrl: "/two" }],
  };
  view.rerender(<BackgroundEvents runId="shared" detail={changed} />);
  expect(await screen.findByText("Updated result")).toBeVisible();
  expect(read).toHaveBeenCalledTimes(2);
  expect(stop).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Stop Events run" }));
  expect(stop).toHaveBeenCalledWith({ runId: "shared" });
});
