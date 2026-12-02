import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { describeAsSlug } from "@mcpjam/sdk/browser";
import { ErrorCard } from "../error-card";

describe("ErrorCard secondary action", () => {
  const error = () => describeAsSlug("auth/consent_required", new Error("x"));

  it("puts the second fix right after the main one on the card", () => {
    const onSecondary = vi.fn();
    render(
      <ErrorCard
        error={error()}
        density="card"
        action={{ label: "Buy credits", onClick: vi.fn() }}
        secondaryAction={{ label: "Turn on auto-reload", onClick: onSecondary }}
      />,
    );
    const main = screen.getByRole("button", { name: "Buy credits" });
    const second = screen.getByRole("button", { name: "Turn on auto-reload" });
    expect(main.nextElementSibling).toBe(second);
    fireEvent.click(second);
    expect(onSecondary).toHaveBeenCalledTimes(1);
  });
});
