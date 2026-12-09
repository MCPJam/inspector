import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RunPageTabs } from "../run-page-tabs";
import { parseEvalRouteFromUrl } from "@/lib/eval-route-url";
import { buildEvaluatePath } from "@/lib/app-navigation";

describe("RunPageTabs", () => {
  it("renders Results and Review and switches", async () => {
    const onChange = vi.fn();
    render(<RunPageTabs value="results" onChange={onChange} />);
    expect(screen.getByRole("button", { name: "Results" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(onChange).toHaveBeenCalledWith("review");
  });

  it("keeps the tab in the URL", () => {
    const path = buildEvaluatePath({ type: "run-detail", suiteId: "s", runId: "r", view: "review" });
    expect(path).toContain("view=review");
    const [pathname, search] = path.split("?");
    expect(parseEvalRouteFromUrl("/evaluate", pathname, search)).toMatchObject({ view: "review" });
  });
});
