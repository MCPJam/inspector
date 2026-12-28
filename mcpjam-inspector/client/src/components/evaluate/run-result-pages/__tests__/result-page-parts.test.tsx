import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { IterationResultBadge } from "../result-page-parts";

describe("IterationResultBadge", () => {
  it("keeps the warning tone the row's dot uses for a run that left its recording", () => {
    render(<IterationResultBadge result="left_recording" />);
    expect(screen.getByText("Left the recording")).toHaveClass("bg-warning/20");
  });
});
