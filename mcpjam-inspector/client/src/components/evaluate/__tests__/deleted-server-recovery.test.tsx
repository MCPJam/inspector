import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ImportDatasetDialog } from "../import-dataset-dialog";
import { EvalGenerationWorkspace } from "../eval-generation-workspace";
import {
  evalSuiteKey,
  useEvalGeneration,
} from "@/lib/mcpjam-agent/eval-workspace";

vi.mock("@/hooks/use-is-member-actor", () => ({
  useIsMemberActor: () => true,
}));

describe("Deleted-server recovery in Import and Generate Retry (PLB-705 / PLB-451)", () => {
  beforeEach(() => {
    useEvalGeneration.setState({ suites: {} });
  });

  it("ImportDatasetDialog shows deleted server alert, disables Extract cases, and links to suite settings", () => {
    const onOpenChange = vi.fn();
    const onOpenSettings = vi.fn();
    render(
      <ImportDatasetDialog
        open
        onOpenChange={onOpenChange}
        projectId="proj_1"
        suiteId="suite_1"
        deletedServerReason='Server "billing" in this suite&#39;s server group was deleted. Pick another server or group in suite settings.'
        onOpenSettings={onOpenSettings}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("billing");
    expect(
      screen.getByRole("button", { name: "Extract cases" }),
    ).toBeDisabled();
    fireEvent.click(
      screen.getByRole("button", { name: "Open suite settings" }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it("EvalGenerationWorkspace offers Suite settings instead of Retry generation on deleted-server error", () => {
    const onChangeServers = vi.fn();
    useEvalGeneration.setState({
      suites: {
        [evalSuiteKey({ projectId: "proj_1", suiteId: "suite_1" })]: {
          status: "failed",
          drafts: [],
          error:
            'Server "billing" in this environment\'s server group was deleted. Pick the servers again before running.',
        },
      },
    });
    render(
      <EvalGenerationWorkspace
        projectId="proj_1"
        suiteId="suite_1"
        suiteName="Billing Suite"
        autoStart={false}
        onChangeServers={onChangeServers}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain(
      'Server "billing" in this environment\'s server group was deleted.',
    );
    expect(
      screen.queryByRole("button", { name: "Retry generation" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Suite settings" }));
    expect(onChangeServers).toHaveBeenCalledOnce();
  });
});
