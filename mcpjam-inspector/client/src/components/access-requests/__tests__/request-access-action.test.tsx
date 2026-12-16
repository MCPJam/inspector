import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readPendingAccessRequest,
  readSentRequests,
  rememberSentRequest,
  savePendingAccessRequest,
  sha256HexClient,
} from "../pending-access-request";

const analyticsMocks = vi.hoisted(() => ({
  track: vi.fn(),
  getAnalyticsAnonymousId: vi.fn(() => "anon_pre_signin_123"),
}));
vi.mock("@/lib/analytics", () => analyticsMocks);

const authState = vi.hoisted(() => ({
  user: null as { id: string } | null,
  isLoading: false,
  signIn: vi.fn(),
}));
vi.mock("@/hooks/use-inspector-auth", () => ({
  useInspectorAuth: () => authState,
}));

const dbUserState = vi.hoisted(() => ({ ready: false }));
vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => dbUserState.ready,
}));

const requestAccessMock = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({
  useMutation: () => requestAccessMock,
}));

const toastError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast", () => ({ toast: { error: toastError } }));

import { RequestAccessAction } from "../request-access-action";

describe("RequestAccessAction signed-out resume", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    analyticsMocks.track.mockReset();
    analyticsMocks.getAnalyticsAnonymousId.mockReturnValue("anon_pre_signin_123");
    authState.user = null;
    authState.isLoading = false;
    authState.signIn.mockReset();
    dbUserState.ready = false;
    requestAccessMock.mockReset();
    requestAccessMock.mockResolvedValue({ status: "sent" });
    toastError.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("saves the project id + anon id and tags login_button_clicked when signed out", async () => {
    const projectId = "proj_signed_out_1";
    const expectedHash = await sha256HexClient(projectId);

    render(<RequestAccessAction projectId={projectId} />);
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Sign in to ask for access" }),
      ).toBeInTheDocument();
    });
    // Allow sha256 effect to settle before click.
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Sign in to ask for access" }),
    );

    expect(authState.signIn).toHaveBeenCalledTimes(1);
    expect(readPendingAccessRequest(projectId)).toMatchObject({
      projectId,
      anonId: "anon_pre_signin_123",
    });
    expect(analyticsMocks.track).toHaveBeenCalledWith(
      "login_button_clicked",
      expect.objectContaining({
        location: "project_route_inaccessible",
        pending_project_id_hash: expectedHash,
        pre_signin_anon_id: "anon_pre_signin_123",
      }),
    );
  });

  it("sends the request automatically after sign-in once the Convex user row is ready", async () => {
    const projectId = "proj_resume_ok";
    const expectedHash = await sha256HexClient(projectId);
    savePendingAccessRequest(projectId, "anon_pre_signin_123");

    authState.user = { id: "user_1" };
    dbUserState.ready = false;

    const { rerender } = render(<RequestAccessAction projectId={projectId} />);
    expect(
      screen.getByRole("button", { name: "Sending request…" }),
    ).toBeDisabled();
    expect(requestAccessMock).not.toHaveBeenCalled();

    dbUserState.ready = true;
    rerender(<RequestAccessAction projectId={projectId} />);

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Request sent" }),
      ).toBeDisabled();
    });
    expect(requestAccessMock).toHaveBeenCalledWith({
      projectId,
      fromSigninResume: true,
    });
    expect(analyticsMocks.track).toHaveBeenCalledWith(
      "project_access_request_resumed",
      expect.objectContaining({
        outcome: "sent",
        project_id_hash: expectedHash,
        pre_signin_anon_id: "anon_pre_signin_123",
      }),
    );
    expect(readPendingAccessRequest(projectId)).toBeNull();
  });

  it("emits outcome=failed when the resumed request mutation fails", async () => {
    const projectId = "proj_resume_fail";
    savePendingAccessRequest(projectId, "anon_pre_signin_123");
    requestAccessMock.mockRejectedValueOnce(new Error("boom"));

    authState.user = { id: "user_1" };
    dbUserState.ready = true;

    render(<RequestAccessAction projectId={projectId} />);

    await waitFor(() => {
      expect(analyticsMocks.track).toHaveBeenCalledWith(
        "project_access_request_resumed",
        expect.objectContaining({
          outcome: "failed",
          pre_signin_anon_id: "anon_pre_signin_123",
        }),
      );
    });
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("emits outcome=not_ready once on timeout and still sends when ready arrives later", async () => {
    vi.useFakeTimers();
    const projectId = "proj_resume_not_ready";
    savePendingAccessRequest(projectId, "anon_pre_signin_123");

    authState.user = { id: "user_1" };
    dbUserState.ready = false;

    const { rerender } = render(<RequestAccessAction projectId={projectId} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_001);
    });

    expect(analyticsMocks.track).toHaveBeenCalledWith(
      "project_access_request_resumed",
      expect.objectContaining({
        outcome: "not_ready",
        pre_signin_anon_id: "anon_pre_signin_123",
      }),
    );
    expect(requestAccessMock).not.toHaveBeenCalled();
    expect(readPendingAccessRequest(projectId)).not.toBeNull();

    // Still not ready after another timeout window: do not double-report.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_001);
    });
    const notReadyCalls = analyticsMocks.track.mock.calls.filter(
      ([event, props]) =>
        event === "project_access_request_resumed" &&
        (props as { outcome?: string })?.outcome === "not_ready",
    );
    expect(notReadyCalls).toHaveLength(1);

    // Once the Convex user row arrives, the pending request is sent automatically.
    dbUserState.ready = true;
    rerender(<RequestAccessAction projectId={projectId} />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(requestAccessMock).toHaveBeenCalledTimes(1);
    expect(requestAccessMock).toHaveBeenCalledWith({
      projectId,
      fromSigninResume: true,
    });
    expect(
      screen.getByRole("button", { name: "Request sent" }),
    ).toBeDisabled();
    expect(readPendingAccessRequest(projectId)).toBeNull();
  });

  it("does not resend or restart cooldown when a request was already sent in the window", () => {
    const projectId = "proj_already_sent";
    const originalSentAt = Date.now() - 60_000;
    rememberSentRequest(`user_1:${projectId}`, originalSentAt);
    savePendingAccessRequest(projectId, "anon_pre_signin_123");

    authState.user = { id: "user_1" };
    dbUserState.ready = true;

    render(<RequestAccessAction projectId={projectId} />);

    expect(
      screen.getByRole("button", { name: "Request sent" }),
    ).toBeDisabled();
    expect(requestAccessMock).not.toHaveBeenCalled();
    expect(readSentRequests()[`user_1:${projectId}`]).toBe(originalSentAt);
    expect(analyticsMocks.track).toHaveBeenCalledWith(
      "project_access_request_resumed",
      expect.objectContaining({
        outcome: "sent",
        project_id_hash: sha256HexClient(projectId),
        pre_signin_anon_id: "anon_pre_signin_123",
      }),
    );
  });
});
