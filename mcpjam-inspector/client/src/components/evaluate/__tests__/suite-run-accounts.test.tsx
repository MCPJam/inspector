import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, renderHook, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { SuiteRunReview } from "../suite-run-review";
import { RunsAsLine, SuiteRunsAsLine } from "../suite-runs-as";
import {
  scopeAccountPreflight,
  useSuiteAccountPreflight,
  type AccountPreflight,
} from "../suite-run-account-preflight";
import {
  hasBlockingPreflight,
  type RunPreflightState,
} from "../suite-run-preflight";
import type { EvalCase, EvalSuite } from "../../evals/types";
import type { SuiteAccountsView } from "@/lib/evals/eval-accounts";
import type { RemoteServer } from "@/hooks/useProjects";

const state = vi.hoisted(() => ({
  flag: true,
  view: undefined as unknown,
  navigateApp: vi.fn(),
  queried: [] as string[],
}));

vi.mock("sonner", () => ({ toast: { loading: vi.fn(), error: vi.fn() } }));
vi.mock("posthog-js/react", () => ({
  useFeatureFlagEnabled: (flag: string) =>
    flag === "eval-account-selection-enabled" ? state.flag : false,
}));
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useQueries: (queries: Record<string, { query: never; args: unknown }>) =>
    Object.fromEntries(
      Object.entries(queries).map(([key, { query }]) => {
        state.queried.push(getFunctionName(query));
        return [key, state.view];
      }),
    ),
}));
vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
}));
vi.mock("@/hooks/useProjects", () => ({
  shouldQueryProjectId: () => true,
  useProjectServers: () => ({ servers: projectServers }),
}));
vi.mock("@/lib/app-navigation", async (original) => ({
  ...(await original<typeof import("@/lib/app-navigation")>()),
  navigateApp: (to: string) => state.navigateApp(to),
}));

const projectServers: RemoteServer[] = ["Asana", "Linear"].map((name) => ({
  _id: `srv-${name.toLowerCase()}`,
  projectId: "project",
  name,
  enabled: true,
  transportType: "http",
}));

const suite = {
  _id: "suite",
  name: "Asana task triage",
  projectId: "project",
  environment: { servers: ["Asana", "Linear"] },
} as EvalSuite;
const cases = [{ _id: "one", runs: 1, models: [] }] as unknown as EvalCase[];

const live = {
  connectionId: "conn-live",
  name: "Live",
  isDefault: true,
  needsReauth: false,
};
const dummy = {
  connectionId: "conn-dummy",
  name: "Dummy",
  isDefault: false,
  needsReauth: false,
};

const emptyPreflight: RunPreflightState = {
  disconnected: [],
  removed: [],
  refused: [],
  disabledProviders: [],
  serverName: (ref) => ref,
};

function renderSheet(preflight: RunPreflightState, runCases = cases) {
  // No project: the sheet renders its content with this preflight as given.
  return render(
    <SuiteRunReview
      suite={{ ...suite, projectId: undefined }}
      cases={runCases}
      hostNamesById={new Map()}
      preflight={preflight}
      onStart={vi.fn()}
      onClose={vi.fn()}
    />,
  );
}

beforeEach(() => {
  state.flag = true;
  state.view = undefined;
  state.navigateApp.mockReset();
  state.queried = [];
});

function expectRunsAs(...names: string[]) {
  const line = screen.getByTestId("suite-runs-as");
  expect(line).toHaveTextContent(/^Runs as/);
  expect(line).not.toHaveTextContent("you");
  for (const name of names) expect(within(line).getByText(name)).toBeVisible();
  return line;
}

describe("the Runs as line", () => {
  it("names each server with the accounts its runs use", () => {
    render(
      <RunsAsLine
        entries={[
          {
            serverId: "srv-asana",
            serverName: "Asana",
            accounts: [
              { name: "Dummy", needsReauth: false },
              { name: "Live", needsReauth: false },
            ],
          },
          {
            serverId: "srv-linear",
            serverName: "Linear",
            accounts: [{ name: "Work", needsReauth: false }],
          },
        ]}
      />,
    );
    expectRunsAs("Dummy", "Live", "Asana", "Work", "Linear");
  });

  it("flags an account that needs reconnecting, and says nothing with no entries", () => {
    const { container, rerender } = render(
      <RunsAsLine
        entries={[
          {
            serverId: "srv-asana",
            serverName: "Asana",
            accounts: [{ name: "Dummy", needsReauth: true }],
          },
        ]}
      />,
    );
    expectRunsAs("Dummy", "Asana", "Needs reconnect");
    rerender(<RunsAsLine entries={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("reads the suite's saved choice beside Set up run", () => {
    state.view = {
      servers: [
        {
          serverId: "srv-asana",
          mode: "accounts",
          accounts: [live, dummy],
          chosen: ["conn-dummy"],
        },
      ],
      scheduleOwners: [],
    } satisfies SuiteAccountsView;
    render(<SuiteRunsAsLine suite={suite} projectId="project" />);
    expectRunsAs("Dummy", "Asana");
  });

  it("shows a saved shared choice while account editing is off", () => {
    state.flag = false;
    state.view = {
      servers: [{
        serverId: "srv-asana", mode: "shared", managed: true,
        accounts: [live, dummy], chosen: null, suiteConnectionId: "conn-dummy",
      }],
      scheduleOwners: [],
    } satisfies SuiteAccountsView;
    render(<SuiteRunsAsLine suite={suite} projectId="project" />);
    expectRunsAs("Dummy", "Asana");
  });

  it("says nothing for a server with only one account", () => {
    state.view = {
      servers: [
        { serverId: "srv-asana", mode: "accounts", accounts: [live], chosen: null },
      ],
      scheduleOwners: [],
    } satisfies SuiteAccountsView;
    const { container } = render(
      <SuiteRunsAsLine suite={suite} projectId="project" />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("the Set up run account checks", () => {
  it("allows a run with the first shared account as Default even when listed second", () => {
    state.view = {
      servers: [{
        serverId: "srv-asana",
        mode: "shared",
        managed: true,
        accounts: [{ ...dummy, access: "shared" }, { ...live, access: "shared" }],
        chosen: null,
      }],
      scheduleOwners: [],
    } satisfies SuiteAccountsView;
    const { result } = renderHook(() =>
      useSuiteAccountPreflight({ suite, projectServers }),
    );
    renderSheet({ ...emptyPreflight, ...result.current });
    expect(screen.getByRole("button", { name: "Start run" })).toBeEnabled();
    expect(screen.getByRole("button", { name: /Asana account: Live/ }))
      .toHaveTextContent("(Default)");
  });

  it("waits for a replacement if the saved default is unavailable", async () => {
    state.view = {
      servers: [{
        serverId: "srv-asana",
        mode: "shared",
        managed: true,
        accounts: [
          { ...dummy, access: "shared" },
          { ...live, access: "shared", isDefault: false },
        ],
        chosen: null,
      }],
      scheduleOwners: [],
    } satisfies SuiteAccountsView;
    const { result } = renderHook(() =>
      useSuiteAccountPreflight({ suite, projectServers }),
    );
    const user = userEvent.setup();
    renderSheet({ ...emptyPreflight, ...result.current });
    const start = screen.getByRole("button", { name: "Start run" });
    expect(start).toBeDisabled();
    const picker = screen.getByRole("button", { name: /Asana account: Choose an account/ });
    expect(picker).toHaveAccessibleDescription("Choose an account for this run.");
    await user.click(picker);
    await user.click(screen.getByRole("menuitemradio", { name: /Dummy Shared with project/ }));
    expect(picker).toHaveTextContent("Shared with project");
    expect(start).toBeEnabled();
  });

  it("offers personal accounts for a run without treating a revoked suite choice as personal", async () => {
    const user = userEvent.setup();
    renderSheet({
      ...emptyPreflight,
      sharedServerName: () => "Asana",
      sharedServers: [{
        serverId: "srv-asana",
        mode: "shared",
        managed: true,
        accounts: [{ ...live, access: "personal" }, { ...dummy, access: "shared" }],
        chosen: null,
        suiteConnectionId: live.connectionId,
      }],
    });
    const start = screen.getByRole("button", { name: "Start run" });
    expect(start).toBeDisabled();
    const picker = screen.getByRole("button", { name: /Asana account: Suite account unavailable/ });
    await user.click(picker);
    expect(screen.getByRole("menuitemradio", { name: /Dummy Shared with project/ })).toBeVisible();
    await user.click(screen.getByRole("menuitemradio", { name: /Live Personal/ }));
    expect(picker).toHaveTextContent("Personal");
    expect(start).toBeEnabled();
  });

  it("requires the owner to replace a revoked case choice, even when their own default still works", () => {
    const serverId = "srv-asana";
    const preflight = {
      ...emptyPreflight,
      sharedServerName: () => "Asana",
      sharedServers: [{
        serverId,
        mode: "shared",
        managed: true,
        chosen: null,
        accounts: [{ ...live, access: "personal" }, { ...dummy, access: "shared" }],
      }],
    } satisfies RunPreflightState;
    const pinned = (connectionId: string) => ({
      ...cases[0],
      accounts: [{ serverId, connectionId }],
    });
    const sheet = renderSheet(preflight, [pinned(live.connectionId)]);
    expect(screen.getByRole("button", { name: "Start run" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("Choose another account in that case.");
    sheet.unmount();
    renderSheet(preflight, [pinned(dummy.connectionId)]);
    expect(screen.getByRole("button", { name: "Start run" })).toBeEnabled();
  });

  it("names an account that needs reconnecting and keeps Start run off", async () => {
    renderSheet({
      ...emptyPreflight,
      accountProblems: [
        {
          kind: "needs_reconnect",
          serverId: "srv-asana",
          serverName: "Asana",
          connectionId: "conn-dummy",
          accountName: "Dummy",
        },
      ],
    });
    const notices = screen.getByRole("region", { name: "Before you run" });
    expect(
      within(notices).getByText("Asana Dummy needs reconnect."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start run" })).toBeDisabled();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Reconnect Asana Dummy" }));
    expect(state.navigateApp).toHaveBeenCalledWith("/servers/srv-asana");
  });

  it("asks for a new choice when a chosen account was removed", () => {
    renderSheet({
      ...emptyPreflight,
      accountProblems: [
        { kind: "removed", serverId: "srv-asana", serverName: "Asana" },
      ],
    });
    expect(
      screen.getByText(
        /An account chosen for Asana was removed\. Choose again in the suite's settings\./,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start run" })).toBeDisabled();
    expect(
      hasBlockingPreflight({
        ...emptyPreflight,
        accountProblems: [
          { kind: "removed", serverId: "srv-asana", serverName: "Asana" },
        ],
      }),
    ).toBe(true);
  });

  it("shows whose accounts the run uses and lets it start", () => {
    renderSheet({
      ...emptyPreflight,
      runsAs: [
        {
          serverId: "srv-asana",
          serverName: "Asana",
          accounts: [{ name: "Dummy", needsReauth: false }],
        },
      ],
    });
    expectRunsAs("Dummy", "Asana");
    expect(screen.getByRole("button", { name: "Start run" })).toBeEnabled();
  });

  it("turns the saved choice into the sheet's checks", () => {
    state.view = {
      servers: [
        {
          serverId: "srv-asana",
          mode: "accounts",
          accounts: [live, { ...dummy, needsReauth: true }],
          chosen: ["conn-dummy"],
        },
      ],
      scheduleOwners: [],
    } satisfies SuiteAccountsView;
    const { result } = renderHook(() =>
      useSuiteAccountPreflight({ suite, projectServers }),
    );
    expect(result.current.accountProblems).toEqual([
      {
        kind: "needs_reconnect",
        serverId: "srv-asana",
        serverName: "Asana",
        connectionId: "conn-dummy",
        accountName: "Dummy",
      },
    ]);
    expect(result.current.runsAs).toEqual([
      {
        serverId: "srv-asana",
        serverName: "Asana",
        accounts: [{ name: "Dummy", needsReauth: true }],
      },
    ]);
  });
});

describe("the Set up run account checks, kept to what the run connects", () => {
  // Asana runs on its default; the Linear account chosen needs reconnecting.
  const twoServers = {
    servers: [
      {
        serverId: "srv-asana",
        mode: "accounts",
        accounts: [live, dummy],
        chosen: null,
      },
      {
        serverId: "srv-linear",
        mode: "accounts",
        accounts: [live, { ...dummy, needsReauth: true }],
        chosen: ["conn-dummy"],
      },
    ],
    scheduleOwners: [],
  } satisfies SuiteAccountsView;
  const target = (environmentId: string, server: string) => ({
    environmentId,
    hostName: null,
    serverNames: [server],
    pluginVersionCount: 0,
  });
  const environmentSuite: EvalSuite = {
    ...suite,
    environmentIds: ["env-asana", "env-linear"],
    environmentTargets: [
      target("env-asana", "Asana"),
      target("env-linear", "Linear"),
    ],
  };
  const host = (namedHostId: string, server: string) => ({
    namedHostId,
    enabledOptionalServerIds: [],
    hostName: null,
    resolvedServerNames: [server],
  });
  // Its legacy list names both servers, but each client has servers of its
  // own, and a client runs on those alone.
  const clientSuite: EvalSuite = {
    ...suite,
    environment: { servers: ["Asana", "Linear"] },
    hostAttachments: [
      host("host-asana", "Asana"),
      host("host-linear", "Linear"),
    ],
  };
  const serversOf = (preflight: AccountPreflight) =>
    preflight.runsAs?.map((entry) => entry.serverName);

  beforeEach(() => {
    state.view = twoServers;
  });

  it.each([
    ["environment", environmentSuite, "env"],
    ["client", clientSuite, "host"],
  ] as const)(
    "leaves out a server only an unpicked %s uses",
    (_, picked, prefix) => {
      const { result } = renderHook(() =>
        useSuiteAccountPreflight({ suite: picked, projectServers }),
      );
      const asanaOnly = scopeAccountPreflight(result.current, picked, [
        `${prefix}-asana`,
      ]);
      expect(asanaOnly.accountProblems).toBeUndefined();
      expect(hasBlockingPreflight({ ...emptyPreflight, ...asanaOnly })).toBe(
        false,
      );
      expect(serversOf(asanaOnly)).toEqual(["Asana"]);

      const both = scopeAccountPreflight(result.current, picked, [
        `${prefix}-asana`,
        `${prefix}-linear`,
      ]);
      expect(both.accountProblems).toHaveLength(1);
      expect(serversOf(both)).toEqual(["Asana", "Linear"]);
    },
  );

  it("keeps a planned launch to its servers, and to all of them when unknown", () => {
    const planned = renderHook(() =>
      useSuiteAccountPreflight({
        suite,
        projectServers,
        planned: { environmentIds: [], serverRefs: ["Asana"] },
      }),
    );
    expect(planned.result.current.accountProblems).toBeUndefined();
    expect(serversOf(planned.result.current)).toEqual(["Asana"]);

    const listed = renderHook(() =>
      useSuiteAccountPreflight({
        suite: environmentSuite,
        projectServers,
        planned: { environmentIds: ["env-asana"] },
      }),
    );
    expect(serversOf(listed.result.current)).toEqual(["Asana"]);

    // An environment the suite doesn't list: its servers are unknown, so
    // nothing is left out.
    const unlisted = renderHook(() =>
      useSuiteAccountPreflight({
        suite: environmentSuite,
        projectServers,
        planned: { environmentIds: ["env-elsewhere"] },
      }),
    );
    expect(unlisted.result.current.accountProblems).toHaveLength(1);
  });
});

describe("run server names", () => {
  it("names a server no saved one matches, as an SDK run reported it", () => {
    const sdkSuite = {
      ...suite,
      environment: { servers: ["everything"] },
    } as EvalSuite;
    const { result } = renderHook(() =>
      useSuiteAccountPreflight({ suite: sdkSuite, projectServers }),
    );
    expect(result.current.serverNames).toEqual(["everything"]);
  });

  it("names saved and unsaved servers together", () => {
    state.view = { servers: [], scheduleOwners: [] } satisfies SuiteAccountsView;
    const mixed = {
      ...suite,
      environment: { servers: ["Asana", "everything"] },
    } as EvalSuite;
    const { result } = renderHook(() =>
      useSuiteAccountPreflight({ suite: mixed, projectServers }),
    );
    expect(result.current.serverNames).toEqual(["Asana", "everything"]);
  });
});
