import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";

const state = vi.hoisted(() => ({
  servers: [] as unknown[],
  start: vi.fn(),
  toastError: vi.fn(),
  navigate: vi.fn(),
  eligibility: vi.fn(),
  launch: vi.fn(),
  signedIn: true,
  preview: true,
  climbs: true,
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: state.signedIn, isLoading: false }),
  useMutation: () => state.start,
}));
vi.mock("@/hooks/useProjects", () => ({
  useProjectServers: () => ({ servers: state.servers }),
}));
vi.mock("@/hooks/useEvalsPreview", () => ({ useEvalsPreview: () => state.preview }));
vi.mock("@/hooks/use-soft-query", () => ({
  useSoftQuery: (name: string, args: unknown) =>
    name === "climbs:experimentLaunchEnabled"
      ? state.launch(name, args)
      : state.eligibility(name, args),
}));
vi.mock("@/lib/feature-flags", () => ({ useFeatureFlagEnabled: () => state.climbs }));
vi.mock("@/lib/app-navigation", async (orig) => ({
  ...(await orig<object>()),
  useAppNavigate: () => state.navigate,
}));
vi.mock("@/lib/toast", () => ({
  toast: { error: state.toastError, success: vi.fn() },
}));

import { ClimbFromRunAction } from "../ClimbFromRunButton";
import { JourneyClimbFromRunAction } from "../JourneyClimbFromRunAction";

beforeEach(() => {
  state.start.mockReset();
  state.toastError.mockReset();
  state.navigate.mockReset();
  state.eligibility.mockReset().mockReturnValue({});
  state.launch.mockReset().mockReturnValue({ data: true });
  state.signedIn = state.preview = state.climbs = true;
  vi.stubEnv("VITE_MCPJAM_PRIVATE_EVAL_AUTHORING", "true");
  state.servers = [
    { _id: "srv-stateless", name: "stateless" },
    { _id: "srv-deepwiki", name: "deepwiki" },
    { _id: "srv-mock", name: "deepwiki-climb", lifecycleScope: "mock" },
  ];
});

afterEach(() => vi.unstubAllEnvs());

describe("ClimbFromRunAction", () => {
  it("hides both Preview starts without scoped launch access but keeps ordinary Climb", () => {
    state.launch.mockReturnValue({ data: false });
    const { rerender } = render(<ClimbFromRunAction preview projectId="p1" runId="r1" />);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<ClimbFromRunAction preview projectId="p1" runId="r1" findingId="accepted" />);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<ClimbFromRunAction projectId="p1" runId="r1" />);
    expect(screen.getByRole("button", { name: "Climb from this run" })).toBeVisible();
  });

  it("keeps the ordinary server picker and opens the created experiment in Preview", async () => {
    const projectId = "jd7a7tm9rh2f1k2t0tqeywtd8h7y06qx";
    state.launch.mockReturnValue({ data: true });
    state.start.mockResolvedValue("c1");
    render(<ClimbFromRunAction preview projectId={projectId} runId="r1" serverNames={["deepwiki"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Climb from this run" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("reruns this Benchmark");
    expect(state.launch).toHaveBeenCalledWith("climbs:experimentLaunchEnabled", { projectId });
    fireEvent.click(screen.getByRole("button", { name: "Start climb" }));
    await waitFor(() => expect(state.navigate).toHaveBeenCalledWith(
      `/p/${projectId}/evaluate/preview?tab=experiments&climb=c1`,
    ));
    expect(state.start).toHaveBeenCalledExactlyOnceWith({ projectId, objective: "pass_rate", baselineRunId: "r1", serverId: "srv-deepwiki" });
  });

  it("starts from one accepted finding without making it a score target", async () => {
    state.launch.mockReturnValue({ data: true });
    state.start.mockResolvedValue("c1");
    render(<ClimbFromRunAction preview projectId="p1" runId="r1" findingId="accepted" />);
    fireEvent.click(screen.getByRole("button", { name: "Start experiment" }));
    fireEvent.click(screen.getByRole("radio", { name: "Lower tokens per task" }));
    fireEvent.click(screen.getByRole("button", { name: "Start climb" }));
    await waitFor(() => expect(state.start).toHaveBeenCalledExactlyOnceWith({
      projectId: "p1", baselineRunId: "r1", serverId: "srv-stateless",
      findingId: "accepted", objective: "tokens",
    }));
  });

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

describe("JourneyClimbFromRunAction", () => {
  const props = { projectId: "p1", runId: "r1", completed: true, referenceServerId: "frozen-reference" };
  const action = () => screen.queryByRole("button", { name: "Climb from this run" });

  it.each([
    ["disabled", { data: false }],
    ["pending", {}],
    ["errored", { data: true, error: new Error("Unavailable") }],
  ] as const)("hides eligible Preview Journey starts when launch is %s", (_, result) => {
    state.launch.mockReturnValue(result);
    state.eligibility.mockReturnValue({ data: { eligible: true, serverId: "validated" } });
    const pinned = { ...props, referenceServerId: undefined, inPreview: true };
    const { rerender } = render(<JourneyClimbFromRunAction {...pinned} />);
    expect(action()).toBeNull();
    rerender(<JourneyClimbFromRunAction {...pinned} findingId="accepted" />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(state.start).not.toHaveBeenCalled();
  });

  it.each([
    { referenceServerId: "frozen-reference", serverId: undefined, expected: "frozen-reference" },
    { referenceServerId: undefined, serverId: "validated-target", expected: "validated-target" },
  ])("confirms only $expected in the same Preview project", async ({ referenceServerId, serverId, expected }) => {
    const projectId = "jd7a7tm9rh2f1k2t0tqeywtd8h7y06qx";
    state.eligibility.mockReturnValue({ data: { eligible: true, serverId } });
    state.start.mockResolvedValue("c1");
    render(<JourneyClimbFromRunAction {...props} projectId={projectId} referenceServerId={referenceServerId} inPreview />);
    expect(state.launch).toHaveBeenCalledWith("climbs:experimentLaunchEnabled", { projectId });
    fireEvent.click(screen.getByRole("button", { name: "Climb from this run" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("reruns this Journey");
    expect(state.start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Start climb" }));
    await waitFor(() => expect(state.navigate).toHaveBeenCalledWith(
      `/p/${projectId}/evaluate/preview?tab=experiments&climb=c1`,
    ));
    expect(state.start).toHaveBeenCalledExactlyOnceWith({ projectId, objective: "pass_rate", baselineRunId: "r1", serverId: expected });
  });

  it("does not choose between conflicting targets", () => {
    state.eligibility.mockReturnValue({ data: { eligible: true, serverId: "different" } });
    render(<JourneyClimbFromRunAction {...props} inPreview />);
    expect(action()).toBeNull();
    expect(state.start).not.toHaveBeenCalled();
  });

  it("uses only the eligible run and its frozen reference in the existing Climb dialog", async () => {
    state.launch.mockReturnValue({ data: false });
    state.eligibility.mockReturnValue({ data: { eligible: true } });
    state.start.mockResolvedValue("c1");
    render(<JourneyClimbFromRunAction {...props} />);
    expect(state.launch).toHaveBeenCalledWith("climbs:experimentLaunchEnabled", "skip");
    expect(state.eligibility).toHaveBeenCalledWith("climbs:journeySourceEligibility", {
      projectId: "p1", baselineRunId: "r1",
    });
    fireEvent.click(screen.getByRole("button", { name: "Climb from this run" }));
    expect(screen.getByRole("combobox", { name: "Server" })).toHaveTextContent("Journey reference server");
    expect(state.start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Start climb" }));
    await waitFor(() => expect(state.navigate).toHaveBeenCalledWith("/climbs/c1"));
    expect(state.start).toHaveBeenCalledExactlyOnceWith({ baselineRunId: "r1", serverId: "frozen-reference" });
  });

  it("explains a standalone refusal without offering a fallback", () => {
    state.eligibility.mockReturnValue({ data: {
      eligible: false,
      code: "CLIMB_JOURNEY_ISOLATION_UNAVAILABLE",
      message: "This Journey cannot run in both isolated Climb rounds.",
    } });
    render(<JourneyClimbFromRunAction {...props} referenceServerId={undefined} />);
    expect(screen.getByRole("status")).toHaveTextContent(/cannot run in both isolated Climb rounds/);
    expect(action()).toBeNull();
    expect(state.start).not.toHaveBeenCalled();
  });

  it("fails closed while loading, on null and when the saved reference is missing", () => {
    const { rerender } = render(<JourneyClimbFromRunAction {...props} />);
    expect(screen.getByRole("status")).toHaveTextContent(/Checking Climb eligibility/);
    expect(action()).toBeNull();
    state.eligibility.mockReturnValue({ data: null });
    rerender(<JourneyClimbFromRunAction {...props} />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(action()).toBeNull();
    state.eligibility.mockReturnValue({ data: { eligible: true } });
    rerender(<JourneyClimbFromRunAction {...props} referenceServerId={undefined} />);
    expect(screen.getByRole("status")).toHaveTextContent(/Reload the page or choose a different run/);
    expect(action()).toBeNull();
  });

  it("closes the dialog and hides permission errors when access is lost", () => {
    state.eligibility.mockReturnValue({ data: { eligible: true } });
    const { rerender } = render(<JourneyClimbFromRunAction {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Climb from this run" }));
    expect(screen.getByRole("dialog")).toBeVisible();
    state.eligibility.mockReturnValue({ error: new Error("Private backend detail") });
    rerender(<JourneyClimbFromRunAction {...props} />);
    expect(screen.getByRole("status")).toHaveTextContent(/Reload the page or choose a different run/);
    expect(screen.queryByText(/Private backend detail/)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(action()).toBeNull();
    expect(state.start).not.toHaveBeenCalled();
  });

  it.each(["signedIn", "preview", "climbs", "build"] as const)("skips the query when %s is off", (gate) => {
    if (gate === "build") vi.stubEnv("VITE_MCPJAM_PRIVATE_EVAL_AUTHORING", "false");
    else state[gate] = false;
    state.eligibility.mockReturnValue({ data: { eligible: true } });
    render(<JourneyClimbFromRunAction {...props} />);
    expect(state.eligibility).toHaveBeenLastCalledWith("climbs:journeySourceEligibility", "skip");
    expect(action()).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });
});
