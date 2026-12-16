import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen, userEvent, waitFor } from "@/test";
import type { PendingGenerated } from "@/lib/evals/generated-recovery-api";
import {
  pendingSummary,
  PendingGeneratedBanner,
} from "../pending-generated-notice";

const convex = vi.hoisted(() => ({
  pending: undefined as PendingGenerated | undefined,
  dismiss: vi.fn(),
  restore: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useQuery: () => convex.pending,
  useMutation: (ref: unknown) => {
    const name = String(
      (ref as Record<symbol, string>)[Symbol.for("functionName")],
    );
    return name.includes("restore") ? convex.restore : convex.dismiss;
  },
}));
const flag = vi.hoisted(() => ({ on: true as boolean | undefined }));
vi.mock("@/lib/feature-flags", () => ({
  useFeatureFlagEnabled: () => flag.on,
}));
vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
}));
const toastMock = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
);
vi.mock("@/lib/toast", () => ({ toast: toastMock }));

function group(jobId: string, count: number, running = false) {
  return {
    jobId,
    status: running ? ("pending" as const) : ("completed" as const),
    phase: "publish",
    running,
    createdAt: Date.now() - 35 * 60_000,
    createdBy: { userId: "u", name: "Priya" },
    availableTools: [],
    suiteServers: [],
    drafts: Array.from({ length: count }, (_, i) => ({
      draftId: `${jobId}-${i}`,
    })),
  } as unknown as PendingGenerated["groups"][number];
}
function waiting(...groups: PendingGenerated["groups"]): PendingGenerated {
  return {
    waitingCount: groups.reduce((n, g) => n + g.drafts.length, 0),
    running: groups.some((g) => g.running),
    groups,
  };
}
const onReview = vi.fn();
const renderBanner = () =>
  renderWithProviders(
    <PendingGeneratedBanner projectId="p" suiteId="s" onReview={onReview} />,
  );

beforeEach(() => {
  convex.pending = undefined;
  convex.dismiss.mockReset().mockResolvedValue({ dismissedIds: ["a", "b"] });
  convex.restore.mockReset().mockResolvedValue({ restoredIds: ["a", "b"] });
  onReview.mockReset();
  flag.on = true;
  toastMock.mockReset();
});

describe("PendingGeneratedBanner", () => {
  it("stays hidden until the rollout flag is on", () => {
    convex.pending = waiting(group("j1", 2));
    flag.on = undefined;
    renderBanner();
    expect(screen.queryByTestId("pending-generated-banner")).toBeNull();
  });

  it("renders nothing while loading or when no tests are waiting", () => {
    const { rerender } = renderBanner();
    expect(screen.queryByTestId("pending-generated-banner")).toBeNull();
    convex.pending = waiting();
    rerender(
      <PendingGeneratedBanner projectId="p" suiteId="s" onReview={onReview} />,
    );
    expect(screen.queryByTestId("pending-generated-banner")).toBeNull();
  });

  it("counts the waiting tests and opens the review", async () => {
    convex.pending = waiting(group("j2", 1), group("j1", 3));
    renderBanner();
    expect(
      screen.getByText("4 generated tests not added yet"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("From 2 generations, the latest 35 min ago"),
    ).toBeInTheDocument();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Review" }));
    expect(onReview).toHaveBeenCalledOnce();
  });

  it("shows a running generation with View and no Dismiss", () => {
    convex.pending = waiting(group("j1", 2, true));
    renderBanner();
    expect(screen.getByText("Generating tests…")).toBeInTheDocument();
    expect(screen.getByText("2 written so far")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  it("dismisses every waiting test after confirming, with an Undo", async () => {
    convex.pending = waiting(group("j1", 2));
    renderBanner();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.getByText("Dismiss 2 generated tests?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Dismiss 2" }));
    await waitFor(() =>
      expect(convex.dismiss).toHaveBeenCalledWith({ suiteId: "s" }),
    );
    expect(toastMock).toHaveBeenCalledWith(
      "Dismissed 2 generated tests.",
      expect.objectContaining({
        action: expect.objectContaining({ label: "Undo" }),
      }),
    );
    const { action } = toastMock.mock.calls[0][1] as {
      action: { onClick: () => void };
    };
    action.onClick();
    await waitFor(() =>
      expect(convex.restore).toHaveBeenCalledWith({
        suiteId: "s",
        draftIds: ["a", "b"],
      }),
    );
  });

  it("keeps them when the reader backs out", async () => {
    convex.pending = waiting(group("j1", 1));
    renderBanner();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    await user.click(screen.getByRole("button", { name: "Keep them" }));
    expect(convex.dismiss).not.toHaveBeenCalled();
  });
});

describe("pendingSummary", () => {
  it("names one generation by its age", () => {
    expect(pendingSummary(waiting(group("j1", 1)))).toBe(
      "Generated 35 min ago",
    );
  });
});
