import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  LOCAL_BROWSER_INSTALL_COMMAND,
  type LocalWebClientStatus,
} from "@/lib/web-accounts/local-sign-in";
import { useLocalWebClientStore } from "@/stores/local-web-client-store";
import {
  localPaneState,
  useLocalWebClientPaneParts,
} from "../LocalWebClientPane";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  signIn: vi.fn(),
  show: vi.fn(),
  install: vi.fn(),
  toast: { error: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/lib/web-accounts/local-sign-in", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/web-accounts/local-sign-in")
  >()),
  readLocalWebClientStatus: mocks.read,
  signInLocalWebClient: mocks.signIn,
  showLocalWebClientSignIn: mocks.show,
  installLocalBrowser: mocks.install,
}));

const status = (
  change: Partial<LocalWebClientStatus> = {},
): LocalWebClientStatus => ({
  signIn: "signed_in",
  browser: { state: "ready" },
  relay: "ready",
  ...change,
});

/** The panel's layout: the chip in its top bar, the banner, then the body. */
function Pane() {
  const parts = useLocalWebClientPaneParts("claude");
  return (
    <>
      <div>{parts?.chip}</div>
      {parts?.banner}
      {parts?.blocker}
    </>
  );
}

async function mount(answer: LocalWebClientStatus) {
  mocks.read.mockResolvedValue(answer);
  render(<Pane />);
  await waitFor(() => expect(mocks.read).toHaveBeenCalledWith("claude"));
  await waitFor(() =>
    expect(useLocalWebClientStore.getState().statuses.claude).toEqual(answer),
  );
}

describe("local web client pane", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    useLocalWebClientStore.setState({
      statuses: {},
      errors: {},
      signingIn: {},
    });
  });

  it("shows the account on this computer once signed in", async () => {
    await mount(status());
    expect(screen.getByTestId("local-web-status-chip")).toHaveTextContent(
      "Claude webSigned inThis computer",
    );
    expect(screen.getByTestId("local-web-pane-note")).toHaveTextContent(
      "Claude web opens in its own window on this computer when you send a message.",
    );
  });

  it("offers Sign in when signed out, and shows the window while it's open", async () => {
    await mount(status({ signIn: "signed_out" }));
    expect(screen.getByTestId("local-web-status-chip")).toHaveTextContent(
      "Not signed in",
    );
    expect(screen.getByTestId("local-web-pane-note")).toHaveTextContent(
      "Send a message to open a window and sign in to claude.ai.",
    );

    let close: (after: LocalWebClientStatus) => void = () => undefined;
    mocks.signIn.mockReturnValue(new Promise((resolve) => (close = resolve)));
    mocks.show.mockResolvedValue(null);
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(mocks.signIn).toHaveBeenCalledWith("claude");
    expect(screen.getByTestId("local-web-status-chip")).toHaveTextContent(
      "Signing in…",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Show sign-in window" }),
    );
    expect(mocks.show).toHaveBeenCalledWith("claude");

    await act(async () => close(status()));
    expect(screen.getByTestId("local-web-status-chip")).toHaveTextContent(
      "Signed in",
    );
  });

  it("shows the whole install command when the browser is missing", async () => {
    await mount(
      status({ signIn: "browser_missing", browser: { state: "missing" } }),
    );
    expect(screen.getByTestId("local-web-status-chip")).toHaveTextContent(
      "Browser not installed",
    );
    const command = screen.getByTestId("browser-install-command");
    expect(command).toHaveTextContent(LOCAL_BROWSER_INSTALL_COMMAND);
    // It wraps instead of being cut off.
    expect(command).toHaveClass("whitespace-pre-wrap", "break-words");
    expect(command).not.toHaveClass("truncate");
    expect(screen.getByTestId("browser-install-message")).toHaveTextContent(
      "Claude web needs Chromium to open claude.ai. It's about 150 MB.",
    );
    expect(screen.getByTestId("local-web-pane-note")).toHaveTextContent(
      "claude.ai works once Chromium is installed. Install it above.",
    );
    // The button installs; there is nothing to check again.
    expect(
      screen.queryByRole("button", { name: "Check again" }),
    ).not.toBeInTheDocument();
  });

  it("installs Chromium from the banner, then reads the progress", async () => {
    await mount(
      status({ signIn: "browser_missing", browser: { state: "missing" } }),
    );
    mocks.install.mockResolvedValue({ browser: { state: "installing" } });
    mocks.read.mockResolvedValue(
      status({
        signIn: "browser_missing",
        browser: { state: "installing", percent: 5 },
      }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Install Chromium" }),
    );
    expect(mocks.install).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(screen.getByTestId("local-web-status-chip")).toHaveTextContent(
        "Installing browser 5%",
      ),
    );
  });

  it("says why the install failed and offers to try again", async () => {
    await mount(
      status({
        signIn: "browser_missing",
        browser: { state: "failed", error: "The download timed out." },
      }),
    );
    expect(screen.getByTestId("browser-install-message")).toHaveTextContent(
      "Chromium didn't install. The download timed out.",
    );
    mocks.install.mockResolvedValue({ browser: { state: "installing" } });
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(mocks.install).toHaveBeenCalledOnce();
  });

  it("leaves the command out in the desktop app", async () => {
    window.isElectron = true;
    try {
      await mount(
        status({ signIn: "browser_missing", browser: { state: "missing" } }),
      );
      expect(
        screen.getByRole("button", { name: "Install Chromium" }),
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId("browser-install-command"),
      ).not.toBeInTheDocument();
    } finally {
      window.isElectron = undefined;
    }
  });

  it("shows install progress while the browser installs", async () => {
    await mount(
      status({
        signIn: "browser_missing",
        browser: { state: "installing", percent: 42 },
      }),
    );
    expect(screen.getByTestId("local-web-status-chip")).toHaveTextContent(
      "Installing browser 42%",
    );
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
  });

  it("says another Inspector has the client, with nothing to press here", async () => {
    await mount(status({ relay: "replaced", signIn: "signed_out" }));
    expect(screen.getByTestId("local-web-status-chip")).toHaveTextContent(
      "In use by another Inspector",
    );
    expect(screen.getByTestId("local-web-pane-note")).toHaveTextContent(
      "Another MCPJam Inspector on this computer is using Claude web. Close it, then restart this one.",
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says when the site can't reach this Inspector, with no tunnel step", async () => {
    await mount(status({ relay: "unreachable" }));
    expect(screen.getByTestId("local-web-status-chip")).toHaveTextContent(
      "claude.ai can't reach this Inspector",
    );
    expect(screen.getByTestId("local-web-pane-note")).toHaveTextContent(
      "claude.ai can't reach this Inspector. Check your internet connection.",
    );
    expect(document.body).not.toHaveTextContent(
      /tunnel|MCPJAM_INSPECTOR_PUBLIC_URL/i,
    );
  });

  it("says another chat has the profile and checks again on request", async () => {
    await mount(status({ signIn: "in_use" }));
    expect(screen.getByTestId("local-web-status-chip")).toHaveTextContent(
      "In use by another chat",
    );
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });

  it("shows why the check failed", async () => {
    mocks.read.mockRejectedValue(
      new Error("Couldn't check the Claude web sign-in: timed out Try again."),
    );
    render(<Pane />);
    await waitFor(() =>
      expect(screen.getByTestId("local-web-status-chip")).toHaveTextContent(
        "Couldn't check sign-in",
      ),
    );
    expect(screen.getByTestId("local-web-pane-note")).toHaveTextContent(
      "timed out",
    );
  });
});

describe("localPaneState", () => {
  it("puts an open sign-in window first", () => {
    expect(localPaneState(status({ signIn: "in_use" }), true, undefined)).toBe(
      "signing_in",
    );
    expect(localPaneState(undefined, false, undefined)).toBe("checking");
    expect(
      localPaneState(status({ relay: "connecting" }), false, undefined),
    ).toBe("signed_in");
  });
});
