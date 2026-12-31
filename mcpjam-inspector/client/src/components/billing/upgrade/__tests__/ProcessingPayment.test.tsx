import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ProcessingPayment } from "../UpgradeSuccess";

describe("ProcessingPayment", () => {
  it("explains the wait only after the first note fades out", () => {
    render(<ProcessingPayment action={null} />);
    expect(screen.queryByTestId("upgrade-processing-slow")).toBeNull();
    fireEvent.animationEnd(
      screen.getByText(/This usually takes a few seconds/),
    );
    expect(screen.getByTestId("upgrade-processing-slow")).toHaveTextContent(
      "Stripe hasn't confirmed your payment yet.",
    );
    expect(screen.queryByText(/This usually takes a few seconds/)).toBeNull();
  });
});
