import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

const { authState, settleMock } = vi.hoisted(() => ({
  authState: { isLoading: true, user: null as { id: string } | null },
  settleMock: vi.fn(),
}));

vi.mock("@workos-inc/authkit-react", () => ({ useAuth: () => authState }));
vi.mock("@/lib/auth/signin-tracking", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/signin-tracking")>()),
  settleSignInOnLoad: settleMock,
}));

// The settled flag lives in module scope, so each test loads a fresh copy.
async function loadSettler() {
  vi.resetModules();
  return (await import("../SignInAttemptSettler")).SignInAttemptSettler;
}

describe("SignInAttemptSettler", () => {
  beforeEach(() => {
    settleMock.mockReset();
    authState.isLoading = true;
    authState.user = null;
    window.history.replaceState({}, "", "/");
  });

  it("waits for AuthKit to load and reads the callback from the first-render URL", async () => {
    const SignInAttemptSettler = await loadSettler();
    window.history.replaceState({}, "", "/callback?code=abc");
    const { rerender } = render(
      <SignInAttemptSettler redirectUri="/callback" />,
    );
    expect(settleMock).not.toHaveBeenCalled();

    // AuthKit strips `code` before it finishes loading.
    window.history.replaceState({}, "", "/callback");
    authState.isLoading = false;
    authState.user = { id: "user_1" };
    rerender(<SignInAttemptSettler redirectUri="/callback" />);

    expect(settleMock).toHaveBeenCalledTimes(1);
    expect(settleMock).toHaveBeenCalledWith("code_callback", true);
  });

  it("settles once per page load, across rerenders and remounts", async () => {
    const SignInAttemptSettler = await loadSettler();
    authState.isLoading = false;
    const { rerender, unmount } = render(
      <SignInAttemptSettler redirectUri="/callback" />,
    );
    rerender(<SignInAttemptSettler redirectUri="/callback" />);
    unmount();
    render(<SignInAttemptSettler redirectUri="/callback" />);

    expect(settleMock).toHaveBeenCalledTimes(1);
    expect(settleMock).toHaveBeenCalledWith("other", false);
  });
});
