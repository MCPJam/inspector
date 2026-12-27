import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import type { ClimbDetail } from "../climb-api";
import type { ClimbMockSignIn, MockSignInRow, MockSignIns } from "../climb-sign-in-api";

const answers: Record<string, unknown> = {};
const state = vi.hoisted(() => ({
  mutations: {} as Record<string, ReturnType<typeof vi.fn>>,
  signInToMock: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: never) => answers[getFunctionName(ref)],
  useQueries: (queries: Record<string, { query: never }>) =>
    Object.fromEntries(
      Object.entries(queries).map(([key, { query }]) => [key, answers[getFunctionName(query)]]),
    ),
  useMutation: (ref: never) => (state.mutations[getFunctionName(ref)] ??= vi.fn()),
}));
vi.mock("@/lib/app-navigation", async (orig) => ({
  ...(await orig<object>()),
  useAppNavigate: () => vi.fn(),
}));
vi.mock("@/lib/feature-flags", () => ({ useFeatureFlagEnabled: () => true }));
vi.mock("@/state/server-actions-context", () => ({
  useServerActionsOptional: () => ({ signInToMock: state.signInToMock }),
}));
vi.mock("@/lib/toast", () => ({ toast: state.toast }));

import { ClimbPage } from "../ClimbPage";

const NOW = Date.now();

function signIn(overrides: Partial<ClimbMockSignIn> = {}): ClimbMockSignIn {
  return {
    ask: "on-connect",
    challenge: "http",
    scopes: [
      { name: "orders:read", description: "See your orders.", implies: [] },
      { name: "orders:write", description: "Cancel your orders.", implies: ["orders:read"] },
    ],
    tools: [
      { name: "list_products", rule: "public" },
      { name: "search_catalog", rule: "public" },
      { name: "get_my_orders", rule: ["orders:read"] },
      { name: "cancel_order", rule: ["orders:write"] },
    ],
    registration: { dynamic: true, clientIdMetadataDocuments: true, preregistered: [] },
    tokens: { accessTokenSeconds: 3600, refreshTokens: true, refreshTokenDays: 30 },
    sources: { scopes: "protected-resource-metadata", "tokens.accessTokenSeconds": "your-sign-in" },
    notMocked: ["enterprise-managed-authorization"],
    faultsOn: [],
    differsFromBaseline: false,
    liveCallTools: ["search_catalog"],
    yours: {
      state: "live",
      identity: { kind: "test", name: "Ada" },
      missingScopes: [],
      realAccount: { name: "Work", serverName: "Acme Orders", state: "ok" },
    },
    ...overrides,
  };
}

const runs: MockSignInRow = {
  id: "s-runs",
  mine: true,
  runSignIn: true,
  person: { name: "You" },
  identity: { name: "Ada", subject: "ada" },
  realAccount: { name: "Work", state: "ok" },
  client: { id: "mcpjam", name: "MCPJam" },
  scopes: ["orders:read", "orders:write"],
  createdAt: NOW - 3_600_000,
  lastUsedAt: NOW - 300_000,
};
const samsChatGpt: MockSignInRow = {
  id: "s-sam",
  mine: false,
  runSignIn: false,
  person: { name: "Sam Lee" },
  identity: { name: "Grace", subject: "grace" },
  realAccount: { name: "Account 2", state: "needs-reconnect" },
  client: { id: "chatgpt", name: "ChatGPT" },
  scopes: ["orders:read"],
  createdAt: NOW - 7_200_000,
  lastRefusal: { at: NOW - 120_000, error: "invalid_grant", fault: "refresh-refused" },
};

function open(read: ClimbMockSignIn, list: MockSignIns | Error) {
  const detail: ClimbDetail = {
    climb: {
      _id: "c1",
      projectId: "p1",
      suiteId: "s1",
      baselineRunId: "r0",
      serverId: "srv-acme",
      targets: [{ key: "pass_rate", kind: "pass_rate", title: "Pass rate" }],
      state: "running",
      bestRunId: "r0",
      createdAt: 1,
    },
    baseline: { pass_rate: { value: 9, total: 15 } },
    rounds: [],
    mock: { id: "m1", name: "Acme Orders mock", headVersion: 4, signIn: read },
  };
  answers["climbs:get"] = detail;
  answers["mockSignIn:listMockSignIns"] = list;
  answers["servers:getProjectServers"] = [{ _id: "srv-acme", name: "Acme Orders" }];
  render(<ClimbPage climbId="c1" projectId="p1" />);
  fireEvent.click(screen.getAllByRole("button", { name: "Sign-in details" })[0]);
  return screen.getByRole("dialog");
}

const section = (sheet: HTMLElement, name: string) =>
  within(within(sheet).getByRole("region", { name }));

beforeEach(() => {
  state.signInToMock.mockResolvedValue({ kind: "redirect" });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  state.mutations = {};
});

describe("Sign-in details", () => {
  it("lists MCPJam's runs first with both identities, then others'", () => {
    const sheet = open(signIn(), { canEndOthers: false, signIns: [runs, samsChatGpt] });
    expect(within(sheet).getByText("Acme Orders mock, version 4.", { exact: false })).toBeTruthy();
    const items = section(sheet, "Sign-ins").getAllByRole("listitem");
    expect(items[0].textContent).toContain("MCPJam runsUsed by rounds");
    expect(items[0].textContent).toContain("Signed in by you as");
    expect(items[0].textContent).toContain("Live calls use");
    expect(items[0].textContent).toContain("Last used 5 minutes ago");
    expect(items[1].textContent).toContain("Signed in by Sam Lee as");
    expect(items[1].textContent).toContain("Needs reconnect");
    expect(items[1].textContent).toContain(
      "Last refused 2 minutes ago with invalid_grant, caused by the fault refresh-refused.",
    );
    // Someone else's sign-in, and the viewer doesn't edit the mock: no actions.
    expect(within(items[1]).queryByRole("button")).toBeNull();
  });

  it("expires the viewer's own access token", async () => {
    const sheet = open(signIn(), { canEndOthers: false, signIns: [runs] });
    await act(async () => {
      fireEvent.click(within(sheet).getByRole("button", { name: "Expire access token" }));
    });
    expect(state.mutations["mockSignIn:expireMockSignIn"]).toHaveBeenCalledWith({
      signInId: "s-runs",
    });
    expect(state.toast.success).toHaveBeenCalledWith(
      "The access token for MCPJam runs expired. Its next call refreshes it.",
    );
  });

  it("says the client signs in again when the mock issues no refresh tokens", async () => {
    const sheet = open(
      signIn({ tokens: { accessTokenSeconds: 3600, refreshTokens: false, refreshTokenDays: 0 } }),
      { canEndOthers: false, signIns: [runs] },
    );
    await act(async () => {
      fireEvent.click(within(sheet).getByRole("button", { name: "Expire access token" }));
    });
    expect(state.toast.success).toHaveBeenCalledWith(
      "The access token for MCPJam runs expired. Rounds can't run until you sign in to the mock again.",
    );
    const runsRow = section(sheet, "Sign-ins").getAllByRole("listitem")[0];
    await act(async () => {
      fireEvent.click(within(runsRow).getByRole("button", { name: "Sign in again" }));
    });
    expect(state.signInToMock).toHaveBeenCalled();
  });

  it("offers no new sign-in on a live runs row when the mock issues refresh tokens", () => {
    const sheet = open(signIn(), { canEndOthers: false, signIns: [runs] });
    const runsRow = section(sheet, "Sign-ins").getAllByRole("listitem")[0];
    expect(within(runsRow).queryByRole("button", { name: "Sign in again" })).toBeNull();
  });

  it("says when the access token couldn't be expired", async () => {
    state.mutations["mockSignIn:expireMockSignIn"] = vi.fn().mockRejectedValue(new Error("MOCK_SIGN_IN_NOT_FOUND"));
    const sheet = open(signIn(), { canEndOthers: false, signIns: [runs] });
    await act(async () => {
      fireEvent.click(within(sheet).getByRole("button", { name: "Expire access token" }));
    });
    expect(state.toast.error).toHaveBeenCalledWith(
      "Couldn't expire the access token for MCPJam runs. Try again.",
    );
  });

  it("ends a sign-in only after confirming; editors can end anyone's", async () => {
    const sheet = open(signIn(), { canEndOthers: true, signIns: [runs, samsChatGpt] });
    expect(within(sheet).getByText("You edit this mock, so you can end anyone's sign-in.")).toBeTruthy();
    const sams = section(sheet, "Sign-ins").getAllByRole("listitem")[1];
    expect(within(sams).queryByRole("button", { name: "Expire access token" })).toBeNull();
    fireEvent.click(within(sams).getByRole("button", { name: "End sign-in" }));
    const confirm = screen.getByRole("alertdialog");
    expect(within(confirm).getByText("End Sam Lee's ChatGPT sign-in?")).toBeTruthy();
    expect(state.mutations["mockSignIn:endMockSignIn"]).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(confirm).getByRole("button", { name: "End sign-in" }));
    });
    expect(state.mutations["mockSignIn:endMockSignIn"]).toHaveBeenCalledWith({ signInId: "s-sam" });
  });

  it("names the faults that are on, with the command that turns them off", () => {
    const sheet = open(signIn({ faultsOn: ["refresh-refused"] }), { canEndOthers: false, signIns: [runs] });
    const faults = section(sheet, "Faults");
    expect(faults.getByText("refresh-refused")).toBeTruthy();
    expect(faults.getByText(/--path auth.faults --value '\[\]'/)).toBeTruthy();
  });

  it("shows how the mock asks, with sources, Before sign-in, and the address", () => {
    const sheet = open(signIn({ ask: "when-needed" }), { canEndOthers: false, signIns: [runs] });
    const asks = section(sheet, "How the mock asks");
    expect(asks.getByText("When a client calls a tool that needs a scope, by refusing the request.")).toBeTruthy();
    const before = asks.getByText("Anyone can list the mock's tools.", { exact: false });
    expect(before.textContent).toBe(
      "Anyone can list the mock's tools. list_products answers from saved answers. search_catalog makes live calls to Acme Orders with no credentials.",
    );
    expect(asks.getByText("From the resource metadata Acme Orders publishes.")).toBeTruthy();
    expect(asks.getByText("From your sign-in to Acme Orders.")).toBeTruthy();
    expect(asks.getByText("cancel_order")).toBeTruthy();
    expect(asks.getByText("Enterprise-managed authorization (XAA).")).toBeTruthy();
    expect(section(sheet, "Address").getByText(`${window.location.origin}/api/web/mock-mcp/m1`)).toBeTruthy();
  });

  it("leaves Before sign-in out for a mock that asks on connect", () => {
    const sheet = open(signIn(), { canEndOthers: false, signIns: [runs] });
    expect(section(sheet, "How the mock asks").queryByText("Before sign-in")).toBeNull();
  });

  it("opens from a notice while not signed in, with Sign in for MCPJam runs", () => {
    const none = signIn({ yours: { state: "none", missingScopes: [] } });
    const sheet = open(none, { canEndOthers: false, signIns: [samsChatGpt] });
    const first = section(sheet, "Sign-ins").getAllByRole("listitem")[0];
    expect(first.textContent).toContain("MCPJam runs Used by roundsNot signed in.");
    fireEvent.click(within(first).getByRole("button", { name: "Sign in to the mock" }));
    expect(state.signInToMock).toHaveBeenCalledWith("m1");
  });

  it("says when the list of sign-ins can't be read", () => {
    const sheet = open(signIn(), new Error("FORBIDDEN"));
    expect(
      within(sheet).getByText("Couldn't load the mock's sign-ins. Reload the page to try again."),
    ).toBeTruthy();
  });
});
