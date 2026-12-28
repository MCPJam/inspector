import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const authState: { user: { id: string } | null } = { user: null };

vi.mock("@/hooks/use-inspector-auth", () => ({
  useInspectorAuth: () => ({
    user: authState.user,
    signIn: vi.fn(),
    signUp: vi.fn(),
  }),
}));
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isLoading: false }),
}));
vi.mock("@/components/ui/github-star-button", () => ({
  GitHubStarButton: () => <button type="button">Star</button>,
}));
vi.mock("@/components/mcpjam-agent/AgentSidePanelTrigger", () => ({
  AgentSidePanelTrigger: () => <button type="button">Ask</button>,
}));
vi.mock("@/components/onboard-agent/OnboardAgentButton", () => ({
  OnboardAgentButton: () => <button type="button">Connect your agent</button>,
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

import { AuthUpperArea } from "../auth-upper-area";

describe("AuthUpperArea", () => {
  beforeEach(() => {
    authState.user = null;
  });

  it("shows Connect your agent when signed out", () => {
    render(<AuthUpperArea />);
    expect(
      screen.getByRole("button", { name: "Connect your agent" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("shows Connect your agent when signed in", () => {
    authState.user = { id: "user_1" };
    render(<AuthUpperArea />);
    expect(
      screen.getByRole("button", { name: "Connect your agent" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  });

  it("puts Ask rightmost, after the guest actions, when signed out", () => {
    render(<AuthUpperArea />);
    const names = screen.getAllByRole("button").map((b) => b.textContent);
    expect(names.slice(-3)).toEqual(["Sign in", "Create account", "Ask"]);
  });

  it("puts Ask rightmost when signed in", () => {
    authState.user = { id: "user_1" };
    render(<AuthUpperArea />);
    const names = screen.getAllByRole("button").map((b) => b.textContent);
    expect(names.at(-1)).toBe("Ask");
  });

  it("keeps guest actions visible and wraps them in a narrow header", () => {
    const { container } = render(<AuthUpperArea />);

    const connect = screen.getByRole("button", { name: "Connect your agent" });
    const star = screen.getByRole("button", { name: "Star" });
    const createAccount = screen.getByRole("button", {
      name: "Create account",
    });

    expect(container.firstElementChild).toHaveClass(
      "@max-[650px]/header:contents",
    );
    expect(container.firstElementChild?.firstElementChild).toHaveClass(
      "@max-[650px]/header:hidden",
    );
    expect(connect.parentElement).toHaveClass(
      "gap-2",
      "@max-[650px]/header:flex-wrap",
      "@max-[650px]/header:min-w-0",
    );
    expect(star.parentElement).toHaveClass(
      "flex",
      "@max-[860px]/header:hidden",
    );
    expect(connect).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ask" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Sign in" }),
    ).toHaveClass("px-3");
    expect(createAccount).toHaveClass("px-3");
  });
});
