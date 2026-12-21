import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { emptyHostConfigInputV2 } from "@/lib/client-config-v2";
import { hostConfigField } from "@/lib/host-config-field-schema";

// BehaviorTab subscribes to the built-in tools catalog via Convex; stub it.
vi.mock("@/hooks/useBuiltInToolCatalog", () => ({
  useBuiltInToolCatalog: () => [],
}));

// BehaviorTab's model picker reuses the Playground ModelSelector fed by the
// shared app-state + Convex model hooks; stub them so the tab renders
// without providers.
vi.mock("@/hooks/use-available-models", () => ({
  useAvailableModels: () => ({
    availableModels: [
      {
        id: "claude-haiku-4-5",
        name: "Claude Haiku 4.5",
        provider: "anthropic",
      },
    ],
  }),
}));
vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({ capture: vi.fn() }),
  useFeatureFlagEnabled: () => false,
}));
vi.mock("@/components/chat-v2/chat-input/model/provider-logo", () => ({
  ProviderLogo: ({ provider }: { provider: string }) => (
    <span aria-hidden="true">{provider}</span>
  ),
}));

import { BehaviorTab } from "../BehaviorTab";

function StatefulBehaviorTab() {
  const [draft, setDraft] = useState(emptyHostConfigInputV2());
  return <BehaviorTab draft={draft} onDraftChange={setDraft} attention={[]} />;
}

/**
 * Coupling test: the focus tabs read their labels and descriptions from
 * the shared `host-config-field-schema`, not inline strings. If someone
 * renames `temperature.label` in the schema, this test fails first and
 * the tab catches up automatically — that's the contract being asserted.
 *
 * BehaviorTab is the proof of the pattern (most fields per tab). The
 * minor ProtocolTab + AppsExtensionTab couplings are covered by the
 * schema's `hostConfigField()` throw-on-typo guard at call site.
 */
describe("BehaviorTab consumes labels from the shared schema", () => {
  function renderTab() {
    render(
      <BehaviorTab
        draft={emptyHostConfigInputV2()}
        onDraftChange={vi.fn()}
        attention={[]}
      />
    );
  }

  it("renders the schema label for `temperature`", () => {
    renderTab();
    const label = hostConfigField("temperature").label;
    expect(screen.getAllByText(label).length).toBeGreaterThan(0);
  });

  it("renders the schema label for `requireToolApproval`", () => {
    renderTab();
    const label = hostConfigField("requireToolApproval").label;
    expect(screen.getAllByText(label).length).toBeGreaterThan(0);
  });

  it("renders the schema label for `respectToolVisibility`", () => {
    renderTab();
    const label = hostConfigField("respectToolVisibility").label;
    expect(screen.getAllByText(label).length).toBeGreaterThan(0);
  });

  it("changes each visibility switch independently", async () => {
    const user = userEvent.setup();
    render(<StatefulBehaviorTab />);
    const model = screen.getByRole("switch", { name: "Hide app-only tools from the model" });
    const widget = screen.getByRole("switch", { name: "Block widgets from calling model-only tools" });
    expect(widget).toBeChecked();
    await user.click(widget);
    expect(widget).not.toBeChecked();
    expect(model).toBeChecked();
    await user.click(model);
    expect(model).not.toBeChecked();
    expect(widget).not.toBeChecked();
    await user.click(widget);
    expect(widget).toBeChecked();
    expect(model).not.toBeChecked();
  });

  it("disables only the widget switch when server tools are off", () => {
    const draft = emptyHostConfigInputV2({
      mcpProfile: {
        profileVersion: 1,
        apps: { mcpAppsOverrides: { serverTools: false }, blockModelOnlyCalls: false },
      },
    });
    render(<BehaviorTab draft={draft} onDraftChange={vi.fn()} attention={[]} />);
    const widget = screen.getByRole("switch", { name: "Block widgets from calling model-only tools" });
    expect(widget).toBeDisabled();
    expect(widget).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "Hide app-only tools from the model" })).toBeEnabled();
  });

  it("uses schema labels for MCP image policy controls", () => {
    renderTab();
    for (const field of [
      "modelVisibleMcpToolResults.directContent.image",
      "modelVisibleMcpToolResults.embeddedResources.blob.image",
      "modelVisibleMcpToolResults.linkedResources.blob.image",
    ] as const) {
      const label = hostConfigField(field).label;
      expect(screen.getByRole("switch", { name: label })).toBeInTheDocument();
    }

    const renderLabel = hostConfigField("mcpToolResultImageRendering").label;
    expect(
      screen.getByRole("radiogroup", { name: renderLabel })
    ).toBeInTheDocument();
  });

  it("keeps info hovers for MCP image policy fields", () => {
    renderTab();
    for (const label of [
      "MCP tool-result images",
      "Tool image content",
      "Embedded resource images",
      "Resource link images",
    ] as const) {
      expect(
        screen.getByRole("button", { name: `About ${label}` })
      ).toBeInTheDocument();
    }
  });

  it("toggles MCP image policy fields", async () => {
    const user = userEvent.setup();
    render(<StatefulBehaviorTab />);

    const toggle = screen.getByRole("switch", {
      name: /make tool image content visible to model/i,
    });

    expect(toggle).toBeChecked();

    await user.click(toggle);
    expect(toggle).not.toBeChecked();

    await user.click(toggle);
    expect(toggle).toBeChecked();
  });

  it("forces matching UI image rendering off when model visibility is off", async () => {
    const user = userEvent.setup();
    render(<StatefulBehaviorTab />);

    const modelToggle = screen.getByRole("switch", {
      name: hostConfigField(
        "modelVisibleMcpToolResults.embeddedResources.blob.image"
      ).label,
    });
    const renderToggle = screen.getByRole("switch", {
      name: hostConfigField(
        "mcpToolResultImageRendering.embeddedResources.blob.image"
      ).label,
    });

    expect(modelToggle).toBeChecked();
    expect(renderToggle).toBeChecked();

    await user.click(modelToggle);

    expect(modelToggle).not.toBeChecked();
    expect(renderToggle).not.toBeChecked();
    expect(renderToggle).toBeDisabled();

    await user.click(modelToggle);

    expect(modelToggle).toBeChecked();
    expect(renderToggle).not.toBeChecked();
    expect(renderToggle).not.toBeDisabled();
  });

  it("renders the schema label for `progressiveToolDiscovery`", () => {
    renderTab();
    const label = hostConfigField("progressiveToolDiscovery").label;
    expect(screen.getAllByText(label).length).toBeGreaterThan(0);
  });

  it("renders the schema label for `systemPrompt` (FocusBlock title)", () => {
    renderTab();
    const label = hostConfigField("systemPrompt").label;
    expect(screen.getAllByText(label).length).toBeGreaterThan(0);
  });

  it("renders the schema description for `requireToolApproval`", () => {
    renderTab();
    const desc = hostConfigField("requireToolApproval").description!;
    expect(screen.getAllByText(desc).length).toBeGreaterThan(0);
  });
});
