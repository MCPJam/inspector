import { renderHook } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useDirectChatSessionSubscription } from "../use-direct-chat-session-subscription";

const SESSION = "directChatHistory:getCurrentSession";
const SNAPSHOTS = "directChatHistory:getCurrentSessionWidgetSnapshots";

const mocks = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  requested: [] as { name: string; args: unknown }[],
}));

// As Convex does: `useQuery` throws a query's error during render, and
// `useQueries` hands the same error back as a value.
vi.mock("convex/react", () => ({
  useQuery: (name: string, args: unknown) => {
    if (args === "skip") return undefined;
    mocks.requested.push({ name, args });
    const answer = mocks.answers[name];
    if (answer instanceof Error) throw answer;
    return answer;
  },
  useQueries: (queries: Record<string, { query: any; args: unknown }>) =>
    Object.fromEntries(
      Object.entries(queries).map(([key, { query, args }]) => {
        const name = getFunctionName(query);
        mocks.requested.push({ name, args });
        return [key, mocks.answers[name]];
      }),
    ),
}));
vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
}));

const refusal = () =>
  new ConvexError({
    code: "HISTORY_ACCESS_LIMITED",
    message: "Last 7 days. Upgrade to access full history.",
    windowDays: 7,
    plan: "free",
    upgradePlan: "pro",
  });

const subscribe = (enabled = true) =>
  renderHook(() =>
    useDirectChatSessionSubscription({
      sessionId: "session-1",
      projectId: "project-1",
      enabled,
    }),
  );

describe("useDirectChatSessionSubscription", () => {
  beforeEach(() => {
    mocks.answers = {};
    mocks.requested = [];
  });

  it("returns the live session and its widget snapshots", () => {
    const session = { _id: "session-1", version: 2 };
    mocks.answers = { [SESSION]: session, [SNAPSHOTS]: [] };
    const { result } = subscribe();
    expect(result.current).toEqual({
      session,
      widgetSnapshots: [],
      isHistoryLimited: false,
    });
    expect(mocks.requested).toEqual(
      expect.arrayContaining([
        {
          name: SESSION,
          args: { sessionId: "session-1", projectId: "project-1" },
        },
        { name: SNAPSHOTS, args: { sessionId: "session-1" } },
      ]),
    );
  });

  it("requests nothing while disabled", () => {
    const { result } = subscribe(false);
    expect(mocks.requested).toEqual([]);
    expect(result.current.isHistoryLimited).toBe(false);
  });

  it.each([
    ["the session", { [SESSION]: refusal(), [SNAPSHOTS]: undefined }],
    ["the snapshots", { [SESSION]: undefined, [SNAPSHOTS]: refusal() }],
    ["both", { [SESSION]: refusal(), [SNAPSHOTS]: refusal() }],
  ])("reports a history limit when %s is refused", (_label, answers) => {
    mocks.answers = answers;
    const { result } = subscribe();
    expect(result.current).toEqual({
      session: undefined,
      widgetSnapshots: undefined,
      isHistoryLimited: true,
    });
  });

  it("drops the open session once it ages out of the window", () => {
    mocks.answers = { [SESSION]: { _id: "session-1" }, [SNAPSHOTS]: [] };
    const { result, rerender } = subscribe();
    expect(result.current.session).toEqual({ _id: "session-1" });
    mocks.answers = { [SESSION]: refusal(), [SNAPSHOTS]: refusal() };
    rerender();
    expect(result.current.session).toBeUndefined();
    expect(result.current.isHistoryLimited).toBe(true);
  });

  it.each([
    ["a server error", new Error("Server Error")],
    ["another refusal", new ConvexError({ code: "NOT_FOUND" })],
    [
      "a nested history code",
      new ConvexError({ context: { code: "HISTORY_ACCESS_LIMITED" } }),
    ],
  ])("still throws %s", (_label, error) => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      mocks.answers = { [SESSION]: refusal(), [SNAPSHOTS]: error };
      expect(() => subscribe()).toThrow(error);
    } finally {
      quiet.mockRestore();
    }
  });
});
