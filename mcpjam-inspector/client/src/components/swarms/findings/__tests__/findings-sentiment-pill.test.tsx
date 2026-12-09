import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SentimentPill } from "../findings-sentiment-pill";

describe("findings pill wording", () => {
  it.each([
    ["Stalled", "fail", "Issues found"],
    ["Uneasy", "warn", "Friction detected"],
    ["Satisfied", "ok", "Satisfied"],
    ["Unscored", "muted", "Unscored"],
  ] as const)(
    "renders %s as %s without changing severity",
    (label, tone, expected) => {
      render(<SentimentPill sentiment={{ label, tone }} />);
      expect(screen.getByTestId("findings-sentiment-pill")).toHaveTextContent(
        expected,
      );
      expect(screen.getByTestId("findings-sentiment-pill")).toHaveAttribute(
        "data-tone",
        tone,
      );
      if (label !== expected)
        expect(screen.queryByText(label)).not.toBeInTheDocument();
    },
  );
});
