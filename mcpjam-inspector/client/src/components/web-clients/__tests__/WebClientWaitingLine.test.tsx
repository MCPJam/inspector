import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { WebClientSendGate } from "@/hooks/use-web-client-send-gate";
import { WebClientWaitingLine } from "../WebClientWaitingLine";

describe("WebClientWaitingLine", () => {
  afterEach(cleanup);

  const gate = (change: Partial<WebClientSendGate>) => ({
    waiting: null,
    parked: null,
    notice: null,
    dismissNotice: vi.fn(),
    sendParked: vi.fn(),
    cancel: vi.fn(),
    showSignInWindow: vi.fn(),
    ...change,
  });

  it("asks before sending a prompt that settled while another chat was open", async () => {
    const props = gate({ parked: { kind: "send" } });
    render(<WebClientWaitingLine vendor="claude" gate={props} />);
    expect(screen.getByTestId("web-client-parked-line")).toHaveTextContent(
      "Signed in to claude.ai. Your message is ready to send.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(props.sendParked).toHaveBeenCalledOnce();
  });

  it("waits for the sign-in with Show sign-in window and Cancel", async () => {
    const props = gate({ waiting: { phase: "signing_in" } });
    render(<WebClientWaitingLine vendor="claude" gate={props} />);
    expect(screen.getByTestId("web-client-waiting-line")).toHaveTextContent(
      "Sign in to claude.ai in the window that opened, then close it. Your message sends after.",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Show sign-in window" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.showSignInWindow).toHaveBeenCalledOnce();
    expect(props.cancel).toHaveBeenCalledOnce();
  });

  it("offers only Cancel while the relay connects", () => {
    render(
      <WebClientWaitingLine
        vendor="chatgpt"
        gate={gate({ waiting: { phase: "connecting" } })}
      />,
    );
    expect(screen.getByTestId("web-client-waiting-line")).toHaveTextContent(
      "Connecting chatgpt.com to this Inspector. Your message sends when it connects.",
    );
    expect(
      screen.queryByRole("button", { name: "Show sign-in window" }),
    ).not.toBeInTheDocument();
  });

  it("says why a prompt came back, until dismissed", async () => {
    const props = gate({
      notice:
        "claude.ai can't reach this Inspector, so your message wasn't sent.",
    });
    render(<WebClientWaitingLine vendor="claude" gate={props} />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "so your message wasn't sent",
    );
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(props.dismissNotice).toHaveBeenCalledOnce();
  });
});
