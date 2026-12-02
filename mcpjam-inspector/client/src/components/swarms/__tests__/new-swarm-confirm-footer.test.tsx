import { useUnlimitedCredits } from "@/hooks/useCreditBalance";
import { render, screen } from "@testing-library/react";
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
  it("disables Continue when there is a launch-blocked reason", () => {
    render(
      <NewSwarmConfirmFooter
        {...base}
        launchBlockedReason="Out of MCPJam credits"
      />,
    );
    expect(screen.getByTestId("new-swarm-launch")).toBeDisabled();
  });

  it("enables Start swarm with no launch block", () => {
    render(<NewSwarmConfirmFooter {...base} />);
    expect(screen.getByTestId("new-swarm-launch")).not.toBeDisabled();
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
