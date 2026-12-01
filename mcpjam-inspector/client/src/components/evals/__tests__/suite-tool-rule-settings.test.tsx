import { beforeEach, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { SuiteToolRuleSettings } from "../suite-tool-rule-settings";

const state = vi.hoisted(() => ({
  view: null as unknown,
  save: vi.fn(),
  revoke: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useQuery: () => state.view,
  useMutation: (reference: FunctionReference<"mutation">) =>
    getFunctionName(reference).endsWith(":revokeRule")
      ? state.revoke
      : state.save,
}));
const target = {
  hostId: "host",
  serverId: "server",
  hostName: "Claude Code",
  serverName: "Tools",
  hostConfigId: "config",
  serverRevision: "connection",
};
beforeEach(() => {
  vi.clearAllMocks();
  state.view = { targets: [target], rule: null };
});

it("omits the editor when the backend declines authoring access", () => {
  state.view = null;
  render(<SuiteToolRuleSettings suiteId="suite" cases={[]} />);
  expect(screen.queryByRole("button")).toBeNull();
});
it("sends only exact digests and the revision and connection originally reviewed", async () => {
  const view = render(<SuiteToolRuleSettings suiteId="suite" cases={[]} />);
  fireEvent.click(screen.getByRole("button", { name: "Add rule" }));
  fireEvent.change(screen.getByLabelText("Tool name"), {
    target: { value: "write_marker" },
  });
  fireEvent.change(screen.getByLabelText("Exact arguments (JSON)"), {
    target: { value: '{"marker":"synthetic"}' },
  });
  const expires = new Date(Date.now() + 86400000).toISOString().slice(0, 16);
  fireEvent.change(screen.getByLabelText("Expiry (local time)"), {
    target: { value: expires },
  });
  state.view = {
    targets: [{ ...target, serverRevision: "rotated" }],
    rule: {
      revisionId: "another",
      tool: "other",
      maxCalls: 1,
      expiresAt: Date.now() + 86400000,
    },
  };
  view.rerender(<SuiteToolRuleSettings suiteId="suite" cases={[]} />);
  fireEvent.click(screen.getByRole("button", { name: "Save rule" }));
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(1));
  expect(state.save.mock.calls[0]?.[0]).toEqual({
    suiteId: "suite",
    hostId: "host",
    serverId: "server",
    tool: "write_marker",
    maxCalls: 1,
    expiresAt: new Date(expires).getTime(),
    argumentsDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
    reviewed: {
      revisionId: null,
      revokedAt: null,
      hostConfigId: "config",
      serverRevision: "connection",
    },
  });
});
it("revokes only the reviewed revision on confirmation", async () => {
  state.view = {
    targets: [],
    rule: {
      revisionId: "rev",
      tool: "write_marker",
      maxCalls: 1,
      expiresAt: Date.now() + 30000,
    },
  };
  render(<SuiteToolRuleSettings suiteId="suite" cases={[]} />);
  fireEvent.click(screen.getByRole("button", { name: "Revoke rule" }));
  expect(state.revoke).not.toHaveBeenCalled();
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Revoke rule",
    }),
  );
  await waitFor(() =>
    expect(state.revoke).toHaveBeenCalledWith({
      suiteId: "suite",
      revisionId: "rev",
    }),
  );
});

it("requires the saved case's exact form and sends only its digest", async () => {
  const content = { tray: "lilac" };
  const reply = { action: "accept" as const, content };
  const savedCase = {
    _id: "test-case",
    title: "Form test",
    inputAnswers: [{ ...reply, tool: "choose_tray", server: "Tools" }],
  };
  render(<SuiteToolRuleSettings suiteId="suite" cases={[savedCase]} />);
  fireEvent.click(screen.getByRole("button", { name: "Add rule" }));
  const enter = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  enter("Tool name", "choose_tray");
  enter("Form reply", "test-case");
  enter("Call limit per run", "2");
  enter(
    "Expiry (local time)",
    new Date(Date.now() + 86400000).toISOString().slice(0, 16),
  );
  enter("Exact server question", "Which tray?");
  enter(
    "Requested form schema (JSON)",
    JSON.stringify({
      type: "object",
      properties: { tray: { type: "string" } },
      required: ["tray"],
    }),
  );
  enter("Expected reply (JSON)", JSON.stringify({ action: "decline" }));
  const submit = screen.getByRole("button", { name: "Save rule" });
  fireEvent.click(submit);
  expect(await screen.findByRole("alert")).toHaveTextContent("first matching");
  expect(state.save).not.toHaveBeenCalled();
  enter("Expected reply (JSON)", JSON.stringify(reply));
  fireEvent.click(submit);
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(1));
  const sent = state.save.mock.calls[0]?.[0];
  expect(sent.formFixtureDigest).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(sent)).not.toContain("lilac");
});

it("shows a changed connection and keeps revocation available", () => {
  state.view = {
    targets: [],
    rule: {
      revisionId: "rev",
      hostId: "host",
      serverId: "server",
      tool: "write_marker",
      expiresAt: Date.now() + 30000,
      maxCalls: 1,
      connectionMatches: false,
      authorAuthorized: true,
    },
  };
  render(<SuiteToolRuleSettings suiteId="suite" cases={[]} />);
  expect(screen.getByText(/selected client or server changed/)).toBeVisible();
  expect(screen.getByText(/Attach an eligible client/)).toBeVisible();
  expect(screen.queryByRole("button", {name:"Replace rule"})).toBeNull();
  expect(screen.getByRole("button", { name: "Revoke rule" })).toBeEnabled();
});
it("shows expiry while the settings page remains open", () => {
  vi.useFakeTimers();
  try {
    state.view = {
      targets: [target],
      rule: {
        revisionId: "rev",
        hostId: "host",
        serverId: "server",
        tool: "write_marker",
        expiresAt: Date.now() + 30000,
        maxCalls: 1,
        connectionMatches: true,
        authorAuthorized: true,
      },
    };
    render(<SuiteToolRuleSettings suiteId="suite" cases={[]} />);
    expect(screen.getByText(/Approved · write_marker/)).toBeVisible();
    act(() => vi.advanceTimersByTime(30001));
    expect(screen.getByText(/Expired · write_marker/)).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});
