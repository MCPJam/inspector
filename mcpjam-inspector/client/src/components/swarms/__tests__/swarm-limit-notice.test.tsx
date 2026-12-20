import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FindingsLaunchReason } from "../findings/findings-summary-card";

describe("Swarms LimitNotice live wiring", () => {
  it("renders LimitNotice with Upgrade and Switch CTAs for native harness trial exhaustion (no BYOK)", () => {
    render(
      <FindingsLaunchReason
        reason="This organization has used its 20 free native harness turns."
      />,
    );
    expect(
      screen.getByText("Native harness trial finished"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Upgrade to Pro" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Switch to MCPJam Harness" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Use own API key" }),
    ).not.toBeInTheDocument();
  });

  it("renders LimitNotice with Open billing and View usage on spend budget refusal (no BYOK)", () => {
    render(
      <FindingsLaunchReason
        reason="An owner or admin must raise the organization spend budget."
      />,
    );
    expect(screen.getByText("Spend budget reached")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Open billing" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "View usage" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Use own API key" }),
    ).not.toBeInTheDocument();
  });
});
