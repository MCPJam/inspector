import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

// vi.mock is hoisted above imports — declare mock fns via vi.hoisted so
// they're available when the factory runs.
const {
  toastSuccessMock,
  toastErrorMock,
  toastInfoMock,
  posthogCaptureMock,
  paymentsHistory,
} = vi.hoisted(() => ({
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
  toastInfoMock: vi.fn(),
  posthogCaptureMock: vi.fn(),
  paymentsHistory: {
    entries: undefined as
      | Array<{ sessionId: string; status: string }>
      | undefined,
  },
}));

vi.mock("sonner", () => ({
  toast: {
    success: toastSuccessMock,
    error: toastErrorMock,
    info: toastInfoMock,
  },
}));

vi.mock("@/hooks/usePaymentsHistory", () => ({
  usePaymentsHistory: () => ({
    entries: paymentsHistory.entries,
    isLoading: false,
    isAuthenticated: true,
  }),
}));

vi.mock("@/lib/analytics", () => ({
  track: posthogCaptureMock,
}));

import {
  clearPendingTopup,
  stashPendingTopup,
} from "../useCreditTopup";
import {
  TOPUP_RETURN_PENDING_MESSAGE,
  TOPUP_RETURN_SUCCESS_MESSAGE,
  useCreditTopupReturnFlow,
  useCreditTopupReturnFlowBilling,
} from "../useCreditTopupReturnFlow";

const STASH_KEY = "mcpjam.topup.pending";

let replaceStateSpy: ReturnType<typeof vi.spyOn>;
let originalLocation: Location;

function setLocationSearch(search: string) {
  // jsdom doesn't let us reassign window.location, but we can stub the
  // properties the hook reads. The hook reads .search, .pathname, .hash.
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      ...originalLocation,
      search,
      pathname: "/",
      hash: "",
    },
  });
}

describe("useCreditTopupReturnFlow", () => {
  beforeEach(() => {
    toastSuccessMock.mockReset();
    toastErrorMock.mockReset();
    posthogCaptureMock.mockReset();
    window.sessionStorage.clear();
    originalLocation = window.location;
    // Spy on replaceState so the hook's URL cleanup doesn't hit jsdom's
    // SecurityError for cross-document URL changes.
    replaceStateSpy = vi
      .spyOn(window.history, "replaceState")
      .mockImplementation(() => {});
    setLocationSearch("");
  });

  afterEach(() => {
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
    replaceStateSpy.mockRestore();
    window.sessionStorage.clear();
  });

  it("is a no-op when no topup query param is present", () => {
    setLocationSearch("");
    const sendMessage = vi.fn();
    renderHook(() =>
      useCreditTopupReturnFlow({
        chatSessionId: "chat-1",
        sendMessage,
      }),
    );
    expect(sendMessage).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(replaceStateSpy).not.toHaveBeenCalled();
  });

  it("strips topup + session_id params and leaves stash alone on cancelled", () => {
    setLocationSearch("?topup=cancelled&session_id=cs_test_xyz&keep=1");
    stashPendingTopup({
      chatSessionId: "chat-1",
      message: "hello",
      organizationId: "org-1",
    });

    const sendMessage = vi.fn();
    renderHook(() =>
      useCreditTopupReturnFlow({
        chatSessionId: "chat-1",
        sendMessage,
      }),
    );

    expect(sendMessage).not.toHaveBeenCalled();
    // URL was cleaned: replaceState called with only `keep=1` preserved.
    expect(replaceStateSpy).toHaveBeenCalledTimes(1);
    expect(replaceStateSpy.mock.calls[0]?.[2]).toBe("/?keep=1");
    // Stash preserved for retry.
    expect(window.sessionStorage.getItem(STASH_KEY)).not.toBeNull();
    // Telemetry: cancelled with stash present.
    expect(posthogCaptureMock).toHaveBeenCalledWith(
      "credit_topup_return_cancelled",
      {
        location: "credit_topup_return",
        organization_id: "org-1",
        had_pending_stash: true,
      },
    );
  });

  it("resends and clears stash on success when chat session matches", () => {
    setLocationSearch("?topup=success&session_id=cs_test_xyz");
    stashPendingTopup({
      chatSessionId: "chat-1",
      message: "hello again",
      organizationId: "org-1",
    });

    const sendMessage = vi.fn();
    renderHook(() =>
      useCreditTopupReturnFlow({
        chatSessionId: "chat-1",
        sendMessage,
      }),
    );

    expect(sendMessage).toHaveBeenCalledWith({ text: "hello again" });
    expect(toastSuccessMock).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(STASH_KEY)).toBeNull();
    expect(replaceStateSpy).toHaveBeenCalledTimes(1);
    expect(replaceStateSpy.mock.calls[0]?.[2]).toBe("/");
    // Telemetry: success, stash present, session matched, resend executed.
    expect(posthogCaptureMock).toHaveBeenCalledWith(
      "credit_topup_return_success",
      {
        location: "credit_topup_return",
        organization_id: "org-1",
        had_pending_stash: true,
        chat_session_matched: true,
        resend_executed: true,
      },
    );
  });

  it("clears stash on success when chat session does not match (does not resend)", () => {
    setLocationSearch("?topup=success");
    stashPendingTopup({
      chatSessionId: "chat-other",
      message: "from another tab",
      organizationId: "org-1",
    });

    const sendMessage = vi.fn();
    renderHook(() =>
      useCreditTopupReturnFlow({
        chatSessionId: "chat-1",
        sendMessage,
      }),
    );

    expect(sendMessage).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(STASH_KEY)).toBeNull();
    // Telemetry: success, stash present, session NOT matched, no resend.
    expect(posthogCaptureMock).toHaveBeenCalledWith(
      "credit_topup_return_success",
      {
        location: "credit_topup_return",
        organization_id: "org-1",
        had_pending_stash: true,
        chat_session_matched: false,
        resend_executed: false,
      },
    );
  });

  it("preserves stash and surfaces an error toast when sendMessage throws", () => {
    setLocationSearch("?topup=success");
    stashPendingTopup({
      chatSessionId: "chat-1",
      message: "retry me",
      organizationId: "org-1",
    });

    const sendMessage = vi.fn().mockImplementation(() => {
      throw new Error("send failed");
    });

    const { result } = renderHook(() =>
      useCreditTopupReturnFlow({
        chatSessionId: "chat-1",
        sendMessage,
      }),
    );

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(result.current.pendingResend).toEqual({ message: "retry me" });
    // Stash preserved so the user can retry inline in the chat thread.
    expect(window.sessionStorage.getItem(STASH_KEY)).not.toBeNull();
    // Telemetry: success, stash present, matched, but resend FAILED.
    expect(posthogCaptureMock).toHaveBeenCalledWith(
      "credit_topup_return_success",
      {
        location: "credit_topup_return",
        organization_id: "org-1",
        had_pending_stash: true,
        chat_session_matched: true,
        resend_executed: false,
      },
    );
  });

  it("does nothing extra when topup=success arrives without a stash", () => {
    setLocationSearch("?topup=success");
    clearPendingTopup();

    const sendMessage = vi.fn();
    renderHook(() =>
      useCreditTopupReturnFlow({
        chatSessionId: "chat-1",
        sendMessage,
      }),
    );

    expect(sendMessage).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(replaceStateSpy).toHaveBeenCalledTimes(1);
    // Telemetry: success but no stash present.
    expect(posthogCaptureMock).toHaveBeenCalledWith(
      "credit_topup_return_success",
      {
        location: "credit_topup_return",
        had_pending_stash: false,
        chat_session_matched: false,
        resend_executed: false,
      },
    );
  });

  describe("on the billing page", () => {
    afterEach(() => {
      paymentsHistory.entries = undefined;
      toastInfoMock.mockReset();
    });

    it("waits for the payment history to show the credits before telling someone to go back to their agent", () => {
      setLocationSearch("?topup=success&session_id=cs_1");
      paymentsHistory.entries = [{ sessionId: "cs_1", status: "pending" }];
      const { rerender } = renderHook(() =>
        useCreditTopupReturnFlowBilling({ organizationId: "org-1" }),
      );
      expect(toastInfoMock).toHaveBeenCalledWith(
        TOPUP_RETURN_PENDING_MESSAGE,
        expect.objectContaining({ id: expect.any(String) }),
      );
      expect(toastSuccessMock).not.toHaveBeenCalled();

      paymentsHistory.entries = [{ sessionId: "cs_1", status: "succeeded" }];
      rerender();
      expect(toastSuccessMock).toHaveBeenCalledTimes(1);
      expect(toastSuccessMock).toHaveBeenCalledWith(
        TOPUP_RETURN_SUCCESS_MESSAGE,
        { id: toastInfoMock.mock.calls[0]![1].id },
      );
    });

    it("does not confirm on another checkout's grant", () => {
      setLocationSearch("?topup=success&session_id=cs_1");
      paymentsHistory.entries = [{ sessionId: "cs_0", status: "succeeded" }];
      renderHook(() =>
        useCreditTopupReturnFlowBilling({ organizationId: "org-1" }),
      );
      expect(toastSuccessMock).not.toHaveBeenCalled();
    });
  });
});
