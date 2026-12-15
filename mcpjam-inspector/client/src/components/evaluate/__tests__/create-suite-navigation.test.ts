import { expect, it, vi } from "vitest";
import * as appNavigation from "@/lib/app-navigation";
import { createPlaygroundSuiteNavigation } from "../create-suite-navigation";

it("opens case UVC overrides under Evaluate and returns to the case", () => {
  const navigate = vi.spyOn(appNavigation, "navigateApp").mockImplementation(() => undefined);
  const navigation = createPlaygroundSuiteNavigation();
  navigation.toTestEdit("suite-1", "case-1", { checks: true });
  expect(navigate).toHaveBeenLastCalledWith(
    "/evaluate/suite/suite-1/test/case-1/edit?checks=1",
    { replace: undefined, state: undefined },
  );
  navigation.toTestEdit("suite-1", "case-1");
  expect(navigate).toHaveBeenLastCalledWith(
    "/evaluate/suite/suite-1/test/case-1/edit",
    { replace: undefined, state: undefined },
  );

  const quickRunState = {
    quickRunIterationId: "iter-1",
    quickRunExecutionSummary: {
      total: 2,
      completed: 1,
      failed: 1,
      inProgress: 0,
      iterations: [
        { status: "completed", result: "passed" },
        { status: "failed", result: "failed" },
      ],
    },
  };
  navigation.toTestEdit("suite-1", "case-1", {
    openCompare: true,
    iteration: "iter-1",
    state: quickRunState,
  });
  expect(navigate).toHaveBeenLastCalledWith(
    expect.stringContaining("/evaluate/suite/suite-1/test/case-1/edit"),
    { replace: undefined, state: quickRunState },
  );
});
