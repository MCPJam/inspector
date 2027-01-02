import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Opening a recorded session's draft in a NEW suite: the suite is created
 * from Save as test case's fields and the session's servers, and only once
 * the proposal is in hand, so a proposal that fails leaves no empty suite.
 */

const mocks = vi.hoisted(() => ({
  createSuite: vi.fn(),
  propose: vi.fn(),
  navigateApp: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useQuery: () => undefined,
  useMutation: () => mocks.createSuite,
}));
vi.mock("@/lib/feature-flags", () => ({ useFeatureFlagEnabled: () => true }));
vi.mock("@/contexts/db-user-ready-context", () => ({ useDbUserReady: () => true }));
vi.mock("@/hooks/use-decision-recording", () => ({
  EVAL_RECORDED_CASES_FLAG: "eval-recorded-cases",
  decisionReceiptsWritten: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/apis/session-case-api", () => ({ proposeSessionCase: mocks.propose }));
vi.mock("@/lib/apis/web/chat-history-api", () => ({ getChatHistoryState: vi.fn() }));
vi.mock("@/lib/app-navigation", () => ({
  navigateApp: mocks.navigateApp,
  buildEvaluatePath: (route: Record<string, string>) =>
    `/evaluate/${route.type}/${route.suiteId}/${route.testId}`,
}));
vi.mock("@/lib/toast", () => ({ toast: { error: mocks.toastError } }));

import { useOpenSessionDraft } from "../use-open-session-draft";
import {
  setSessionCaseDraft,
  useSessionCaseDraft,
} from "@/components/evaluate/case-steps/session-draft-store";

const PROPOSAL = {
  sessionId: "cs_doc",
  projectId: "proj-1",
  case: { title: "Draw a dog.", steps: [{ id: "p1", kind: "prompt", prompt: "Draw a dog." }] },
  proposals: [],
  notes: [],
};

const NEW_SUITE = {
  name: "Excalidraw suite",
  serverAttachmentId: "attachment-1",
  hostAttachments: [{ namedHostId: "host-1", enabledOptionalServerIds: [] }],
};

function openInNewSuite() {
  const { result } = renderHook(() => useOpenSessionDraft(null));
  return act(() =>
    result.current.open({
      projectId: "proj-1",
      session: { sessionId: "cs_doc" },
      newSuite: NEW_SUITE,
      serverNames: ["Excalidraw"],
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  setSessionCaseDraft(null);
  mocks.propose.mockResolvedValue(PROPOSAL);
  mocks.createSuite.mockResolvedValue({ _id: "suite-new" });
});

it("keeps the selected first prompt on the stored session draft", async () => {
  const { result } = renderHook(() => ({
    open: useOpenSessionDraft(null).open,
    draft: useSessionCaseDraft(),
  }));

  await act(async () => {
    await expect(
      result.current.open({
        projectId: "proj-1",
        session: { sessionId: "cs_doc" },
        suiteId: "suite-1",
        promptIndex: 0,
      }),
    ).resolves.toBe("opened");
  });

  expect(mocks.propose).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: "cs_doc", promptIndex: 0 }),
  );
  expect(result.current.draft).toMatchObject({
    sessionId: "cs_doc",
    promptIndex: 0,
  });
});

describe("useOpenSessionDraft with a new suite", () => {
  it("creates the suite with the session's servers, then opens the draft there", async () => {
    await expect(openInNewSuite()).resolves.toBe("opened");

    expect(mocks.createSuite).toHaveBeenCalledWith({
      projectId: "proj-1",
      name: "Excalidraw suite",
      environment: { servers: ["Excalidraw"] },
      serverAttachmentId: "attachment-1",
      hostAttachments: [{ namedHostId: "host-1", enabledOptionalServerIds: [] }],
    });
    expect(mocks.propose.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.createSuite.mock.invocationCallOrder[0],
    );
    expect(mocks.navigateApp).toHaveBeenCalledWith("/evaluate/test-edit/suite-new/draft:session");
  });

  it("creates no suite when the proposal fails", async () => {
    mocks.propose.mockRejectedValue(new Error("boom"));

    await expect(openInNewSuite()).resolves.toBe("failed");

    expect(mocks.createSuite).not.toHaveBeenCalled();
    expect(mocks.navigateApp).not.toHaveBeenCalled();
  });

  it("says why the suite couldn't be created, and opens nothing", async () => {
    mocks.createSuite.mockRejectedValue(new Error("This project has reached its suite limit."));

    await expect(openInNewSuite()).resolves.toBe("failed");

    expect(mocks.toastError).toHaveBeenCalledWith("This project has reached its suite limit.");
    expect(mocks.navigateApp).not.toHaveBeenCalled();
  });

  it("says the suite couldn't be created when none comes back", async () => {
    mocks.createSuite.mockResolvedValue(null);

    await expect(openInNewSuite()).resolves.toBe("failed");

    expect(mocks.toastError).toHaveBeenCalledWith("Couldn't create the suite. Try again.");
    expect(mocks.navigateApp).not.toHaveBeenCalled();
  });
});
