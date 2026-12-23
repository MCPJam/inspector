import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import type { ClimbDetail } from "../climb-api";
import type { ClimbMock, ClimbMockSignIn, MockSignInRow } from "../climb-sign-in-api";

// Answers by function name; a function's answer may depend on its args.
const answers: Record<string, unknown> = {};
const reads: [string, unknown][] = [];
const answer = (name: string, args: unknown) => {
  reads.push([name, args]);
  const value = answers[name];
  return typeof value === "function" ? value(args) : value;
};
const state = vi.hoisted(() => ({
  navigateApp: vi.fn(),
  signInToMock: vi.fn(),
  flag: true as boolean | undefined,
  copy: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: never, args: unknown) => answer(getFunctionName(ref), args),
  useQueries: (queries: Record<string, { query: never; args: unknown }>) =>
    Object.fromEntries(
      Object.entries(queries).map(([key, { query, args }]) => [
        key,
        answer(getFunctionName(query), args),
      ]),
    ),
  useMutation: () => vi.fn(),
}));
vi.mock("@/lib/app-navigation", async (orig) => ({
  ...(await orig<object>()),
  useAppNavigate: () => vi.fn(),
  navigateApp: (to: string) => state.navigateApp(to),
}));
vi.mock("@/lib/feature-flags", () => ({
  useFeatureFlagEnabled: (key: string) =>
    key === "mock-servers-enabled" ? state.flag : true,
}));
vi.mock("@/state/server-actions-context", () => ({
  useServerActionsOptional: () => ({ signInToMock: state.signInToMock }),
}));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard: state.copy }));
vi.mock("@/lib/toast", () => ({ toast: state.toast }));

import { ClimbPage } from "../ClimbPage";

const WORK = { name: "Work", serverName: "Acme Orders", state: "ok" as const };

function signIn(overrides: Partial<ClimbMockSignIn> = {}): ClimbMockSignIn {
  return {
    ask: "on-connect",
    challenge: "http",
    scopes: [
      { name: "orders:read", description: "See your orders", implies: [] },
      { name: "orders:write", description: "Cancel your orders", implies: ["orders:read"] },
    ],
    tools: [
      { name: "list_products", rule: "public" },
      { name: "get_my_orders", rule: ["orders:read"] },
    ],
    registration: { dynamic: true, clientIdMetadataDocuments: true, preregistered: [] },
    tokens: { accessTokenSeconds: 3600, refreshTokens: true, refreshTokenDays: 30 },
    sources: {},
    notMocked: [],
    faultsOn: [],
    differsFromBaseline: false,
    liveCallTools: [],
    yours: {
      state: "live",
      identity: { kind: "test", name: "Ada" },
      missingScopes: [],
      realAccount: WORK,
      lastUsedAt: Date.now() - 300_000,
    },
    ...overrides,
  };
}

const yours = (overrides: Partial<ClimbMockSignIn["yours"]>) =>
  signIn({ yours: { ...signIn().yours, ...overrides } });

function mock(read: ClimbMockSignIn | undefined): ClimbMock {
  return { id: "m1", name: "Acme Orders mock", headVersion: 4, ...(read && { signIn: read }) };
}

const detail = (m: ClimbMock | null): ClimbDetail => ({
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
  mock: m,
});

const row = (overrides: Partial<MockSignInRow>): MockSignInRow => ({
  id: "s1",
  mine: true,
  runSignIn: false,
  person: { name: "You" },
  identity: { name: "Ada", subject: "ada" },
  client: { id: "claude-code", name: "Claude Code" },
  scopes: ["orders:read"],
  createdAt: Date.now() - 3_600_000,
  ...overrides,
});

/** The climb page on the latest round's mock, or on the link's. */
function show(read: ClimbMockSignIn | undefined, options: { link?: string; rows?: MockSignInRow[] } = {}) {
  answers["climbs:get"] = (args: { mockId?: string }) =>
    args.mockId === undefined || args.mockId === "m1" ? detail(mock(read)) : undefined;
  answers["mockSignIn:listMockSignIns"] = { canEndOthers: false, signIns: options.rows ?? [] };
  answers["servers:getProjectServers"] = [{ _id: "srv-acme", name: "Acme Orders" }];
  const onLinkDone = vi.fn();
  const view = render(
    <ClimbPage climbId="c1" projectId="p1" linkMockId={options.link} onLinkDone={onLinkDone} />,
  );
  return { ...view, onLinkDone };
}

const notices = () => screen.queryAllByTestId("preflight-notice");
const runsAs = () => screen.queryByTestId("suite-runs-as")?.textContent ?? null;

beforeEach(() => {
  state.flag = true;
  state.signInToMock.mockResolvedValue({ kind: "redirect" });
  state.copy.mockResolvedValue(true);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  reads.length = 0;
  for (const key of Object.keys(answers)) delete answers[key];
});

describe("ClimbPage sign-in", () => {
  it("shows today's page when the mock asks for no sign-in, or mocks are off", () => {
    show(undefined);
    expect(runsAs()).toBeNull();
    expect(notices()).toHaveLength(0);
    expect(screen.getByText("Pass rate")).toBeTruthy();
    cleanup();
    state.flag = false;
    show(yours({ state: "none" }), { link: "m1" });
    expect(notices()).toHaveLength(0);
    expect(reads.some(([, args]) => (args as { mockId?: string }).mockId)).toBe(false);
  });

  it("names the identity and the live calls' account when signed in", () => {
    show(signIn());
    expect(runsAs()).toBe("Runs asAAdaAcme Orders mock·WWorkAcme Orders");
    expect(notices()).toHaveLength(0);
  });

  it("names only the identity when the mock makes no live calls", () => {
    show(yours({ realAccount: undefined }));
    expect(runsAs()).toBe("Runs asAAda·Acme Orders mock");
  });

  it("asks for sign-in when there is none, and signs in to the mock", () => {
    show(yours({ state: "none", identity: undefined }));
    expect(runsAs()).toBeNull();
    const [notice] = notices();
    expect(notice.textContent).toContain(
      "Sign in to the mock to run rounds.",
    );
    fireEvent.click(within(notice).getByRole("button", { name: "Sign in to the mock" }));
    expect(state.signInToMock).toHaveBeenCalledWith("m1");
  });

  it("opened from the agent's link: reads that mock, says why, and focuses Sign in", () => {
    show(yours({ state: "none", identity: undefined }), { link: "m1" });
    expect(reads).toContainEqual(["climbs:get", { climbId: "c1", mockId: "m1" }]);
    expect(notices()[0].textContent).toContain(
      "Your agent's round was refused because you haven't signed in to the mock. No credits were spent.",
    );
    expect(document.activeElement?.textContent).toBe("Sign in to the mock");
  });

  it("after sign-in from the link, says to ask the agent again; Dismiss drops the link", () => {
    const { onLinkDone } = show(signIn(), { link: "m1" });
    expect(screen.getByRole("status").textContent).toContain(
      "You're signed in to the mock, so rounds can run. Ask your agent to submit the round again.",
    );
    expect(onLinkDone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onLinkDone).toHaveBeenCalledTimes(1);
  });

  it("shows a sign-in failure beside the notices", async () => {
    state.signInToMock.mockResolvedValue({
      kind: "error",
      error: "This mock isn't in the project anymore. Reload the page, then try again.",
    });
    show(yours({ state: "none", identity: undefined }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in to the mock" }));
    });
    expect(screen.getByRole("alert").textContent).toContain(
      "This mock isn't in the project anymore. Reload the page, then try again.",
    );
  });

  it("names the missing scopes, with Sign in again", () => {
    show(yours({ missingScopes: ["orders:write"] }));
    const [notice] = notices();
    expect(notice.textContent).toContain(
      "Rounds can't run because your sign-in doesn't grant orders:write, which this version of the mock needs.",
    );
    fireEvent.click(within(notice).getByRole("button", { name: "Sign in again" }));
    expect(state.signInToMock).toHaveBeenCalledWith("m1");
  });

  it("tags an account that needs reconnecting and offers Reconnect", () => {
    show(yours({ realAccount: { ...WORK, state: "needs-reconnect" } }));
    expect(runsAs()).toContain("Needs reconnect");
    const [notice] = notices();
    expect(notice.textContent).toContain(
      "your Acme Orders account Work needs reconnecting. Reconnect it, then ask your agent to submit the round again.",
    );
    fireEvent.click(within(notice).getByRole("button", { name: "Reconnect Work" }));
    expect(state.navigateApp).toHaveBeenCalledWith("/servers/srv-acme");
  });

  it("names only the identity when the account was removed", () => {
    show(yours({ realAccount: { name: null, serverName: "Acme Orders", state: "removed" } }));
    expect(runsAs()).toBe("Runs asAAda·Acme Orders mock");
    const [notice] = notices();
    expect(notice.textContent).toContain(
      "the Acme Orders account your sign-in uses was removed. Sign in again to choose another account.",
    );
    expect(within(notice).getByRole("button", { name: "Sign in again" })).toBeTruthy();
  });

  it("offers Connect when there is no account on the real server", () => {
    show(yours({ realAccount: { name: null, serverName: "Acme Orders", state: "none" } }));
    const [notice] = notices();
    expect(notice.textContent).toContain(
      "Rounds can't run without an account on Acme Orders in this project. Connect one, then sign in to the mock again.",
    );
    fireEvent.click(within(notice).getByRole("button", { name: "Connect Acme Orders" }));
    expect(state.navigateApp).toHaveBeenCalledWith("/servers/srv-acme");
  });

  it("says who ended the sign-in, or why it ended", () => {
    const ended = { id: "s0", runSignIn: true, endedAt: Date.now() - 600_000 };
    show(yours({ state: "ended", endedReason: "ended-by-editor" }), { rows: [row(ended)] });
    expect(runsAs()).toBeNull();
    expect(notices()[0].textContent).toContain(
      "An editor of the mock ended your sign-in 10 minutes ago. Rounds can't run until you sign in again.",
    );
    cleanup();
    show(yours({ state: "ended", endedReason: "refresh-reused" }));
    const [notice] = notices();
    expect(notice.textContent).toContain(
      "The mock ended your sign-in because an app tried to reuse it. Rounds can't run until you sign in again.",
    );
    expect(within(notice).getByRole("button", { name: "Sign in again" })).toBeTruthy();
    cleanup();
    // B4 reports MCPJam's stored credential needing reauth as this ending.
    show(yours({ state: "ended", endedReason: "refresh-refused" }));
    expect(notices()[0].textContent).toContain(
      "The mock refused to renew your sign-in. Rounds can't run until you sign in again.",
    );
  });

  it("names a fault and the client it last refused, and copies the command", async () => {
    const refusal = { at: Date.now() - 120_000, error: "invalid_grant", fault: "refresh-refused" };
    show(signIn({ faultsOn: ["refresh-refused"] }), { rows: [row({ lastRefusal: refusal })] });
    const [notice] = notices();
    expect(notice.textContent).toContain(
      "Rounds are refused while the fault refresh-refused is on. It last refused your sign-in from Claude Code 2 minutes ago.",
    );
    await act(async () => {
      fireEvent.click(within(notice).getByRole("button", { name: "Copy command" }));
    });
    expect(state.copy).toHaveBeenCalledWith(
      "mcpjam cloud mocks patch --project p1 --mock m1 \\\n  --expected-version 4 --path auth.faults --value '[]'",
    );
    expect(state.toast.success).toHaveBeenCalledWith(
      "Command copied. Run it to turn off the mock's faults.",
    );
  });

  it("gives each reason its own notice", () => {
    show(
      yours({
        missingScopes: ["orders:write"],
        realAccount: { ...WORK, state: "needs-reconnect" },
      }),
    );
    expect(notices()).toHaveLength(2);
  });

  it("shows a skeleton while the link's mock loads", () => {
    show(signIn(), { link: "m1" });
    cleanup();
    answers["climbs:get"] = (args: { mockId?: string }) =>
      args.mockId ? undefined : detail(null);
    render(<ClimbPage climbId="c1" projectId="p1" linkMockId="m1" />);
    expect(screen.getByRole("status", { name: "Loading the mock's sign-in" })).toBeTruthy();
    expect(screen.getByText("Pass rate")).toBeTruthy();
  });

  it("shows an error card with Retry when the sign-in can't be read; targets still show", () => {
    answers["climbs:get"] = (args: { mockId?: string }) =>
      args.mockId ? new Error("CLIMB_MOCK_NOT_OF_SERVER") : detail(null);
    render(<ClimbPage climbId="c1" projectId="p1" linkMockId="m9" />);
    expect(screen.getByText("Couldn't load the mock's sign-in")).toBeTruthy();
    expect(screen.getByText("Pass rate")).toBeTruthy();
    const before = reads.filter(([, args]) => (args as { mockId?: string }).mockId).length;
    fireEvent.click(screen.getByRole("button", { name: /Retry/ }));
    const after = reads.filter(([, args]) => (args as { mockId?: string }).mockId).length;
    expect(after).toBeGreaterThan(before);
  });
});
