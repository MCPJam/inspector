import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SwarmRunWindowNotice } from "../swarm-run-window-notice";

describe("SwarmRunWindowNotice", () => {
  it("says part of the swarm run is not shown and where all of it is", () => {
    render(<SwarmRunWindowNotice />);

    const notice = screen.getByTestId("swarm-run-window-notice");
    expect(notice).toHaveAttribute("role", "status");
    expect(notice).toHaveTextContent(
      "Some older sessions from this run aren't shown here. See Sessions or Insights for the full run.",
    );
  });
});
