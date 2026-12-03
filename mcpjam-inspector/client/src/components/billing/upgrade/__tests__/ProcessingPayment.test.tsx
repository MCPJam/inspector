import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { ProcessingPayment } from "../UpgradeSuccess";

describe("ProcessingPayment", () => {
  it("fades in an explanation of the wait after 30 seconds", () => {
    render(<ProcessingPayment action={null} />);
    const slow = screen.getByTestId("upgrade-processing-slow");
    expect(slow).toHaveTextContent("Stripe hasn't confirmed your payment yet.");
    expect(slow).toHaveClass("fill-mode-both");
    expect(slow).toHaveStyle({ animationDelay: "30s" });
  });
});
