import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SwarmRunWindowNotice } from "../swarm-run-window-notice";

describe("SwarmRunWindowNotice", () => {
  it("says part of the swarm run is not shown and where all of it is", () => {
    render(<SwarmRunWindowNotice />);

    const notice = screen.getByTestId("swarm-run-window-notice");
    expect(notice).toHaveAttribute("role", "status");
    expect(notice).toHaveTextContent(
      "Part of this swarm run is not shown here",
    );
    expect(notice).toHaveTextContent(
      "Findings and Run read the project's most recent goal runs, and some of this swarm run's are older. Sessions and Insights cover all of it.",
    );
  });
});
