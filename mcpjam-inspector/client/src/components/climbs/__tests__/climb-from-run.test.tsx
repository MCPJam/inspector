import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";

const state = vi.hoisted(() => ({
  servers: [] as unknown[],
  start: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useMutation: () => state.start,
}));
vi.mock("@/hooks/useProjects", () => ({
  useProjectServers: () => ({ servers: state.servers }),
}));
vi.mock("@/lib/feature-flags", () => ({ useFeatureFlagEnabled: () => true }));
vi.mock("@/lib/app-navigation", async (orig) => ({
  ...(await orig<object>()),
  useAppNavigate: () => vi.fn(),
}));
vi.mock("@/lib/toast", () => ({
  toast: { error: state.toastError, success: vi.fn() },
}));

import { ClimbFromRunAction } from "../ClimbFromRunButton";

beforeEach(() => {
  state.start.mockReset();
  state.toastError.mockReset();
  state.servers = [
    { _id: "srv-stateless", name: "stateless" },
    { _id: "srv-deepwiki", name: "deepwiki" },
    { _id: "srv-mock", name: "deepwiki-climb", lifecycleScope: "mock" },
  ];
});

describe("ClimbFromRunAction", () => {
  it("offers only the servers the run used", async () => {
    render(<ClimbFromRunAction projectId="p1" runId="r1" serverNames={["deepwiki"]} />);
    fireEvent.click(screen.getByRole("button", { name: /Climb from this run/ }));
    const trigger = await screen.findByRole("combobox", { name: "Server" });
    expect(trigger.textContent).toBe("deepwiki");
    state.start.mockResolvedValue("c1");
    fireEvent.click(screen.getByRole("button", { name: "Start climb" }));
    await waitFor(() =>
      expect(state.start).toHaveBeenCalledWith({ baselineRunId: "r1", serverId: "srv-deepwiki" }),
    );
  });

  it("shows the backend's reason when the climb cannot start", async () => {
    state.start.mockRejectedValue(
      new ConvexError({
        code: "CLIMB_SERVER_NOT_IN_RUN",
        message: "The run did not use this server. Pick a server from the run’s server set.",
      }),
    );
    render(<ClimbFromRunAction projectId="p1" runId="r1" />);
    fireEvent.click(screen.getByRole("button", { name: /Climb from this run/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Start climb" }));
    await waitFor(() =>
      expect(state.toastError).toHaveBeenCalledWith(
        "The run did not use this server. Pick a server from the run’s server set.",
      ),
    );
  });
});
