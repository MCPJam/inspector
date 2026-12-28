/**
 * The Triggers tab: hosted-only trigger configuration (Convex) and run
 * history, including the parked state (`tool_outcome_unknown`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import { getFunctionName, type FunctionReference } from "convex/server";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

const queryResults = new Map<string, unknown>();
const setQueryResult = (ref: FunctionReference<"query">, value: unknown) =>
  queryResults.set(getFunctionName(ref), value);
const mutations = new Map<unknown, ReturnType<typeof vi.fn>>();
const mockTrack = vi.fn();

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const result = queryResults.get(getFunctionName(ref));
    if (result instanceof Error) throw result;
    return result;
  },
  useQueries: (queries: { result?: { query: FunctionReference<"query"> } }) =>
    queries.result
      ? { result: queryResults.get(getFunctionName(queries.result.query)) }
      : {},
  useMutation: (ref: unknown) => {
    if (!mutations.has(ref)) mutations.set(ref, vi.fn());
    return mutations.get(ref);
  },
}));

vi.mock("@/lib/analytics", () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({ user: { email: "me@example.com" }, isLoading: false }),
}));

let mockRole: string | undefined;
vi.mock("@/hooks/useProjects", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useProjects")>()),
  useViewerProjectRole: () => ({ role: mockRole, isLoading: false }),
}));

const mockToastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: (...args: unknown[]) => mockToastError(...args),
  },
}));

import { EventTriggersTab, PARKED_EXPLANATION } from "../EventTriggersTab";
import { EVENT_SUBSCRIPTIONS_API } from "@/lib/apis/mcp-events-api";
import {
  CURRENT_USER_QUERY,
  EVENT_TRIGGER_RUNS_API,
  EVENT_TRIGGERS_API,
} from "@/lib/apis/event-triggers-api";

const subscription = {
  _id: "sub_1",
  logicalId: "esub_1",
  projectId: "proj_1",
  binding: { serverId: "srv_1" },
  ownerUserId: "user_1",
  locality: "hosted",
  profile: "draft@28ec35e",
  eventName: "issue.created",
  arguments: {},
  mode: "webhook",
  desiredState: "active",
  observedState: "active",
  generation: 1,
  consecutiveFailures: 0,
};

const trigger = {
  _id: "trg_1",
  projectId: "proj_1",
  subscriptionId: "sub_1",
  name: "Triage new issues",
  instructions: "Label the issue.",
  enabled: true,
  revision: 1,
  approvalPolicy: "deny_writes",
  maxSteps: 8,
  rateLimitPerHour: 30,
  spendCapMicrosPerDay: 2_000_000,
  createdAt: Date.now(),
  updatedAt: Date.now(),
};

const parkedRun = {
  _id: "run_1",
  triggerId: "trg_1",
  subscriptionId: "sub_1",
  namespace: "simulation",
  eventId: "evt_9",
  status: "parked",
  parkedReason: "tool_outcome_unknown",
  error: "tool_outcome_unknown",
  createdAt: Date.now(),
};

describe("EventTriggersTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryResults.clear();
    mutations.clear();
    mockRole = "member";
    setQueryResult(CURRENT_USER_QUERY, { _id: "user_1" });
    setQueryResult(EVENT_SUBSCRIPTIONS_API.list, [
      subscription,
      // A local subscription is never delivered to the hosted runner.
      {
        ...subscription,
        _id: "sub_local",
        locality: "local",
        eventName: "local.only",
      },
      // A teammate's: only its owner can set up its triggers.
      {
        ...subscription,
        _id: "sub_teammate",
        ownerUserId: "user_2",
        eventName: "teammate.event",
      },
    ]);
  });

  it("explains that triggers need a signed-in hosted project", () => {
    render(<EventTriggersTab projectId={null} isSignedInMember={false} />);
    expect(
      screen.getByText("Triggers run on MCPJam's hosted runner"),
    ).toBeInTheDocument();
    expect(mockTrack).toHaveBeenCalledWith("triggers_tab_viewed", {
      location: "triggers_tab",
    });
  });

  it("creates a trigger, converting the daily spend cap to micros", async () => {
    setQueryResult(EVENT_TRIGGERS_API.list, []);
    const create = vi.fn().mockResolvedValue("trg_new");
    mutations.set(EVENT_TRIGGERS_API.create, create);
    render(<EventTriggersTab projectId="proj_1" isSignedInMember />);

    fireEvent.click(screen.getAllByRole("button", { name: /New trigger/ })[0]!);
    const form = await screen.findByTestId("trigger-form");
    const picker = within(form).getByLabelText(
      "Subscription",
    ) as HTMLSelectElement;
    expect(Array.from(picker.options).map((option) => option.value)).toEqual([
      "sub_1",
    ]);

    fireEvent.change(within(form).getByLabelText("Name"), {
      target: { value: "Triage" },
    });
    fireEvent.change(within(form).getByLabelText("Instructions"), {
      target: { value: "Label each new issue." },
    });
    fireEvent.change(within(form).getByLabelText("Daily spend cap ($)"), {
      target: { value: "1.5" },
    });
    fireEvent.change(within(form).getByLabelText("Runs per hour"), {
      target: { value: "12" },
    });

    fireEvent.click(
      within(form).getByRole("button", { name: "Create trigger" }),
    );

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith({
      projectId: "proj_1",
      subscriptionId: "sub_1",
      name: "Triage",
      instructions: "Label each new issue.",
      maxSteps: 8,
      rateLimitPerHour: 12,
      spendCapMicrosPerDay: 1_500_000,
      approvalPolicy: "deny_writes",
    });
  });

  it("shows the backend's reason when it refuses the trigger", async () => {
    setQueryResult(EVENT_TRIGGERS_API.list, []);
    const reason =
      "Only the subscription's owner can set up or change its triggers, because runs use the owner's credentials.";
    mutations.set(
      EVENT_TRIGGERS_API.create,
      vi
        .fn()
        .mockRejectedValue(
          new ConvexError({ code: "FORBIDDEN", message: reason }),
        ),
    );
    render(<EventTriggersTab projectId="proj_1" isSignedInMember />);

    fireEvent.click(screen.getAllByRole("button", { name: /New trigger/ })[0]!);
    const form = await screen.findByTestId("trigger-form");
    fireEvent.change(within(form).getByLabelText("Name"), {
      target: { value: "Triage" },
    });
    fireEvent.change(within(form).getByLabelText("Instructions"), {
      target: { value: "Label each new issue." },
    });
    fireEvent.click(
      within(form).getByRole("button", { name: "Create trigger" }),
    );

    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(reason));
  });

  it("refuses an out-of-range budget before calling the backend", async () => {
    setQueryResult(EVENT_TRIGGERS_API.list, []);
    render(<EventTriggersTab projectId="proj_1" isSignedInMember />);

    fireEvent.click(screen.getAllByRole("button", { name: /New trigger/ })[0]!);
    const form = await screen.findByTestId("trigger-form");
    fireEvent.change(within(form).getByLabelText("Name"), {
      target: { value: "Triage" },
    });
    fireEvent.change(within(form).getByLabelText("Instructions"), {
      target: { value: "Do it." },
    });
    fireEvent.change(within(form).getByLabelText("Max steps"), {
      target: { value: "99" },
    });
    fireEvent.click(
      within(form).getByRole("button", { name: "Create trigger" }),
    );

    expect(await within(form).findByRole("alert")).toHaveTextContent(
      "Max steps must be a whole number from 1 to 32.",
    );
    expect(mutations.get(EVENT_TRIGGERS_API.create)).not.toHaveBeenCalled();
  });

  it.each([EVENT_TRIGGERS_API.list, EVENT_SUBSCRIPTIONS_API.list])(
    "shows an unavailable state when a required Events list is refused (%s)",
    (ref) => {
      setQueryResult(EVENT_TRIGGERS_API.list, [trigger]);
      setQueryResult(ref, new Error("Project access denied"));

      render(<EventTriggersTab projectId="proj_1" isSignedInMember />);

      expect(screen.getByText(/could not load background triggers/i)).toBeVisible();
      expect(screen.queryByRole("button", { name: "New trigger" })).toBeNull();
    },
  );

  it("keeps the selected trigger open when its run history is refused", () => {
    setQueryResult(EVENT_TRIGGERS_API.list, [trigger]);
    setQueryResult(EVENT_TRIGGER_RUNS_API.listForTrigger, new Error("Project access denied"));
    render(<EventTriggersTab projectId="proj_1" isSignedInMember />);
    fireEvent.click(screen.getByRole("button", { name: /Triage new issues/ }));

    expect(screen.getByText(/could not load runs/i)).toBeVisible();
    expect(screen.getByRole("heading", { name: "Triage new issues" })).toBeVisible();
  });

  it("keeps run history open when the selected run is refused", () => {
    setQueryResult(EVENT_TRIGGERS_API.list, [trigger]);
    setQueryResult(EVENT_TRIGGER_RUNS_API.listForTrigger, [parkedRun]);
    setQueryResult(EVENT_TRIGGER_RUNS_API.get, new Error("Project access denied"));
    render(<EventTriggersTab projectId="proj_1" isSignedInMember />);
    fireEvent.click(screen.getByRole("button", { name: /Triage new issues/ }));
    const history = screen.getByTestId("run-history");
    fireEvent.click(within(history).getByRole("button"));

    expect(screen.getByText(/could not load this run/i)).toBeVisible();
    expect(history).toBeVisible();
  });

  it("shows run history with the parked reason, and the run's frozen input", async () => {
    setQueryResult(EVENT_TRIGGERS_API.list, [trigger]);
    setQueryResult(EVENT_TRIGGER_RUNS_API.listForTrigger, [parkedRun]);
    setQueryResult(EVENT_TRIGGER_RUNS_API.get, {
      run: parkedRun,
      input: {
        trigger: { id: "trg_1", revision: 1, instructions: "Label the issue." },
        event: {
          eventId: "evt_9",
          name: "issue.created",
          namespace: "simulation",
          data: { title: "<img src=x onerror=alert(1)>" },
        },
      },
      messages: null,
      result: null,
      calls: [
        {
          callId: "call_1",
          operation: "github.add_label",
          status: "pending",
          replayable: false,
        },
      ],
    });
    const { container } = render(
      <EventTriggersTab projectId="proj_1" isSignedInMember />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Triage new issues/ }));
    const history = await screen.findByTestId("run-history");
    expect(within(history).getByText("parked")).toBeInTheDocument();
    expect(within(history).getByText("simulation")).toBeInTheDocument();
    expect(within(history).getByText("evt_9")).toBeInTheDocument();
    expect(
      within(history).getByText("tool_outcome_unknown"),
    ).toBeInTheDocument();
    expect(history).toHaveTextContent(PARKED_EXPLANATION);

    fireEvent.click(within(history).getByRole("button"));
    const detail = await screen.findByTestId("run-detail");
    expect(detail).toHaveTextContent(PARKED_EXPLANATION);
    expect(within(detail).getByText("github.add_label")).toBeInTheDocument();
    expect(within(detail).getByText("outcome unknown")).toBeInTheDocument();
    // Event data is untrusted: text, never markup.
    const [payload, settings] = within(detail).getAllByTestId("event-data");
    expect(payload).toHaveTextContent("<img src=x onerror=alert(1)>");
    expect(settings).toHaveTextContent("Label the issue.");
    expect(container.querySelector("img")).toBeNull();
  });

  it("shows a teammate's trigger read-only to an admin, but lets them turn it off", async () => {
    mockRole = "admin";
    setQueryResult(EVENT_TRIGGERS_API.list, [
      { ...trigger, subscriptionId: "sub_teammate" },
    ]);
    setQueryResult(EVENT_TRIGGER_RUNS_API.listForTrigger, []);
    render(<EventTriggersTab projectId="proj_1" isSignedInMember />);

    fireEvent.click(screen.getByRole("button", { name: /Triage new issues/ }));
    expect(
      await screen.findByText(
        "Only the subscription's owner can edit or turn on this trigger.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    const toggle = screen.getByRole("switch");
    expect(toggle).not.toBeDisabled();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(mutations.get(EVENT_TRIGGERS_API.setEnabled)).toHaveBeenCalledWith(
        { triggerId: "trg_1", enabled: false },
      ),
    );
  });

  it("gives a regular member no controls on a teammate's trigger", async () => {
    setQueryResult(EVENT_TRIGGERS_API.list, [
      { ...trigger, subscriptionId: "sub_teammate" },
    ]);
    setQueryResult(EVENT_TRIGGER_RUNS_API.listForTrigger, []);
    render(<EventTriggersTab projectId="proj_1" isSignedInMember />);

    fireEvent.click(screen.getByRole("button", { name: /Triage new issues/ }));
    expect(
      await screen.findByText(
        "Only the subscription's owner can change this trigger. A project admin can also turn it off or delete it.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.getByRole("switch")).toBeDisabled();
  });

  it("does not offer turning on a teammate's disabled trigger", async () => {
    mockRole = "admin";
    setQueryResult(EVENT_TRIGGERS_API.list, [
      { ...trigger, subscriptionId: "sub_teammate", enabled: false },
    ]);
    setQueryResult(EVENT_TRIGGER_RUNS_API.listForTrigger, []);
    render(<EventTriggersTab projectId="proj_1" isSignedInMember />);

    fireEvent.click(screen.getByRole("button", { name: /Triage new issues/ }));
    expect(await screen.findByRole("switch")).toBeDisabled();
  });

  it("toggles a trigger off through setEnabled", async () => {
    setQueryResult(EVENT_TRIGGERS_API.list, [trigger]);
    setQueryResult(EVENT_TRIGGER_RUNS_API.listForTrigger, []);
    render(<EventTriggersTab projectId="proj_1" isSignedInMember />);

    fireEvent.click(screen.getByRole("button", { name: /Triage new issues/ }));
    fireEvent.click(await screen.findByRole("switch"));
    await waitFor(() =>
      expect(mutations.get(EVENT_TRIGGERS_API.setEnabled)).toHaveBeenCalledWith(
        {
          triggerId: "trg_1",
          enabled: false,
        },
      ),
    );
  });
});
