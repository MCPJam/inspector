// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { Check } from "lucide-react";
import { StatusPill } from "../components/status-pill";

afterEach(cleanup);

describe("StatusPill", () => {
  it("renders neutral tone by default", () => {
    render(<StatusPill>40 not applicable</StatusPill>);
    const pill = screen.getByText("40 not applicable");
    expect(pill).toHaveAttribute("data-slot", "status-pill");
    expect(pill).toHaveAttribute("data-tone", "neutral");
    expect(pill).toHaveClass("rounded-full", "bg-muted", "text-muted-foreground");
  });

  it.each([
    ["info", "bg-info/10", "text-info"],
    ["success", "bg-success/15", "text-success"],
    ["warning", "bg-warning/15", "text-warning-foreground"],
    ["pending", "bg-pending/15", "text-pending-foreground"],
    ["destructive", "bg-destructive/10", "text-destructive"],
  ] as const)("applies design-system classes for tone=%s", (tone, bg, fg) => {
    render(<StatusPill tone={tone}>{tone} label</StatusPill>);
    const pill = screen.getByText(`${tone} label`);
    expect(pill).toHaveAttribute("data-tone", tone);
    expect(pill).toHaveClass(bg, fg);
  });

  it("renders a leading icon alongside text", () => {
    render(
      <StatusPill tone="success">
        <Check aria-hidden="true" strokeWidth={3} />3 passed
      </StatusPill>,
    );
    const pill = screen.getByText("3 passed");
    expect(pill.querySelector("svg")).not.toBeNull();
  });
});
