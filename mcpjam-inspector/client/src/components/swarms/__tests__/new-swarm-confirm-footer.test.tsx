import { useUnlimitedCredits } from "@/hooks/useCreditBalance";
import { fireEvent, render, screen } from "@testing-library/react";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";
import { describe, expect, it, vi } from "vitest";
import { NewSwarmConfirmFooter } from "../new-swarm-confirm-footer";

vi.mock("@/hooks/useCreditBalance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useCreditBalance")>()),
  useUnlimitedCredits: vi.fn(() => false),
}));

const base = {
  personaTotal: 1,
  conversationCount: 3,
  judge: null,
  sponsoredConversations: 0,
  fundingNotice: null,
  errorMessage: null,
  launching: false,
  launchBlockedReason: null,
  launchDisabled: false,
  onBack: vi.fn(),
  onContinue: vi.fn(),
};

describe("NewSwarmConfirmFooter", () => {
  it("opens the swarm's credit recovery with Start disabled", () => {
    const notifyLimitHit = vi.spyOn(useMCPJamLimitDialogStore.getState(), "notifyLimitHit").mockImplementation(() => {});
    render(
      <NewSwarmConfirmFooter
        {...base}
        organizationId="org-swarm"
        launchBlockedReason="Out of MCPJam credits"
      />,
    );
    expect(screen.getByTestId("new-swarm-launch")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "See credit options" }));
    expect(notifyLimitHit).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: "org-swarm",
      limitKind: "credits",
      surface: "swarm",
      userInitiated: true,
    }));
    expect(base.onContinue).not.toHaveBeenCalled();
    notifyLimitHit.mockRestore();
  });

  it("enables Start swarm with no launch block", () => {
    render(<NewSwarmConfirmFooter {...base} />);
    expect(screen.getByTestId("new-swarm-launch")).not.toBeDisabled();
    expect(screen.queryByRole("button", { name: "See credit options" })).toBeNull();
  });

  it("shows MCPJam coverage beside the conversation and persona totals", () => {
    render(
      <NewSwarmConfirmFooter
        {...base}
        personaTotal={2}
        sponsoredConversations={2}
      />,
    );
    const coverage = screen.getByTestId("new-swarm-sponsored-coverage");
    const personas = screen.getByTestId("new-swarm-conversation-personas");
    expect(coverage).toBeVisible();
    expect(coverage).toHaveTextContent(/^2 Covered by MCPJam$/);
    expect(personas).toHaveTextContent(/^Across 2 personas$/);
    expect(personas.previousElementSibling).toHaveTextContent(
      /^3 Conversations$/,
    );
    expect(coverage.previousElementSibling).toBe(personas.parentElement);
  });

  it("hides funding prompts for an unlimited-credit organization", () => {
    vi.mocked(useUnlimitedCredits).mockReturnValueOnce(true);
    render(
      <NewSwarmConfirmFooter
        {...base}
        sponsoredConversations={2}
        fundingNotice="Review funding before starting."
      />,
    );
    expect(screen.queryByTestId("new-swarm-sponsored-coverage")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the review notice even without a coverage estimate", () => {
    render(
      <NewSwarmConfirmFooter
        {...base}
        fundingNotice="1 conversation will now use org credits."
      />,
    );
    expect(screen.queryByTestId("new-swarm-sponsored-coverage")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "1 conversation will now use org credits.",
    );
  });
});
