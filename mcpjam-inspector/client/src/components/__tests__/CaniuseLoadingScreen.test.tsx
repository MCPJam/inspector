import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import CaniuseLoadingScreen from "../CaniuseLoadingScreen";

describe("CaniuseLoadingScreen", () => {
  afterEach(() => vi.restoreAllMocks());

  it("waits until one second after navigation before fading the spinner in", () => {
    vi.spyOn(performance, "now").mockReturnValue(400);
    render(<CaniuseLoadingScreen />);
    const status = screen.getByRole("status");
    expect(status).toHaveClass("animate-in");
    expect(status.style.animationDelay).toBe("600ms");
    expect(screen.queryByAltText("MCPJam")).toBeNull();
  });

  it("shows the spinner at once when the page is already slow", () => {
    vi.spyOn(performance, "now").mockReturnValue(1500);
    render(<CaniuseLoadingScreen />);
    const status = screen.getByRole("status");
    expect(status).not.toHaveClass("animate-in");
    expect(status.style.animationDelay).toBe("");
  });
});
