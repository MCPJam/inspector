import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  emptyHostConfigInputV2,
  type HostConfigInputV2,
  type ModelVisibleMcpToolResults,
} from "@/lib/client-config-v2";
import { BehaviorTab } from "../BehaviorTab";

// The model picker and harness capability hooks need providers; stub them so
// the test stays on the tool-result control.
vi.mock("@/hooks/use-available-models", () => ({
  useAvailableModels: () => ({ availableModels: [] }),
}));
vi.mock("@/hooks/useHarnessCapabilities", () => ({
  useHarnessCapabilities: () => ({ capabilities: undefined, loading: false }),
}));
vi.mock("@/components/chat-v2/chat-input/model-selector", () => ({
  ModelSelector: () => <div data-testid="model-selector" />,
}));

const LABEL = "Tool results sent to the model";

const imageFlags: ModelVisibleMcpToolResults = {
  directContent: { image: false },
  linkedResources: { blob: { image: false } },
};

function StatefulBehaviorTab({
  initial,
  onDraft,
}: {
  initial: HostConfigInputV2;
  onDraft: (draft: HostConfigInputV2) => void;
}) {
  const [draft, setDraft] = useState(initial);
  return (
    <BehaviorTab
      draft={draft}
      onDraftChange={(updater) =>
        setDraft((prev) => {
          const next = updater(prev);
          onDraft(next);
          return next;
        })
      }
      attention={[]}
    />
  );
}

function renderTab(policy: ModelVisibleMcpToolResults | undefined) {
  const drafts: HostConfigInputV2[] = [];
  render(
    <StatefulBehaviorTab
      initial={{
        ...emptyHostConfigInputV2(),
        modelVisibleMcpToolResults: policy,
      }}
      onDraft={(draft) => drafts.push(draft)}
    />,
  );
  return {
    lastPolicy: () => drafts.at(-1)?.modelVisibleMcpToolResults,
    drafts,
  };
}

describe("BehaviorTab tool results sent to the model", () => {
  it("preserves image flags when changing rules and restoring defaults", async () => {
    const user = userEvent.setup();
    const { lastPolicy } = renderTab(imageFlags);
    const group = within(screen.getByLabelText(LABEL));
    expect(group.queryByText("_meta")).toBeNull();
    for (const [label, rule] of [
      ["Both", "both"],
      ["Text first", "fallback"],
      ["JSON first", "preferred"],
    ]) {
      await user.click(group.getByText(label));
      expect(lastPolicy()).toEqual({ ...imageFlags, structuredContent: rule });
    }
    await user.click(group.getByText("Default"));
    expect(lastPolicy()).toEqual(imageFlags);
  });

  it.each([
    ["a harness", { harness: "claude-code" }],
    ["an agent loop", { agentLoop: "codex" }],
  ] as const)("is hidden on %s client", (_kind, selector) => {
    render(
      <BehaviorTab
        draft={{
          ...emptyHostConfigInputV2(),
          ...selector,
          modelVisibleMcpToolResults: { structuredContent: "preferred" },
        }}
        onDraftChange={vi.fn()}
        attention={[]}
      />,
    );
    // The neighboring image controls still render, so the tab itself did.
    expect(
      screen.getByRole("radiogroup", { name: "Render tool images" }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(LABEL)).not.toBeInTheDocument();
  });

  it("is disabled when the tab is read-only", () => {
    render(
      <BehaviorTab
        draft={emptyHostConfigInputV2()}
        onDraftChange={vi.fn()}
        attention={[]}
        readOnly
      />,
    );
    const group = screen.getByLabelText(LABEL);
    for (const button of within(group).getAllByRole("radio")) {
      expect(button).toBeDisabled();
    }
  });
});
