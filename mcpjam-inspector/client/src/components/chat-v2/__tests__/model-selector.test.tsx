import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { defaultFilter } from "cmdk";
import { ModelSelector, modelFilter } from "../chat-input/model-selector";
import type { ModelDefinition } from "@/shared/types";
import { modelPickerIntentStore } from "@/stores/model-picker-intent-store";
import { pageStore } from "@/test/page-stores";
import { noRunnableHarnessModel } from "@/lib/harness-model-locks";

vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({
    capture: vi.fn(),
  }),
}));

vi.mock("@/lib/analytics", () => ({
  track: vi.fn(),
}));

vi.mock("../chat-input/model/provider-logo", () => ({
  ProviderLogo: ({ provider }: { provider: string }) => (
    <span aria-hidden="true">{provider}</span>
  ),
}));

vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (
    selector: (state: { themeMode: "light" | "dark" }) => unknown
  ) => selector({ themeMode: "light" }),
}));

const models: ModelDefinition[] = [
  {
    id: "gpt-4.1",
    name: "GPT-4.1",
    provider: "openai",
    contextWindow: 128000,
    maxOutputTokens: 4096,
    supportsTools: true,
    supportsVision: true,
    supportsStreaming: true,
  },
  {
    id: "claude-3-7-sonnet",
    name: "Claude 3.7 Sonnet",
    provider: "anthropic",
    contextWindow: 200000,
    maxOutputTokens: 8192,
    supportsTools: true,
    supportsVision: true,
    supportsStreaming: true,
  },
];

const outOfCreditsModels: ModelDefinition[] = [
  {
    id: "anthropic/claude-haiku-4.5",
    name: "Claude Haiku 4.5 (Free)",
    provider: "anthropic",
    disabled: true,
    disabledReason: "You're out of credits. Top up or use your own key.",
  },
  {
    id: "gpt-5-mini",
    name: "GPT-5 Mini",
    provider: "openai",
  },
];

const searchModels: ModelDefinition[] = [
  {
    id: "claude-opus-4-5",
    name: "Claude Opus 4.5",
    provider: "anthropic",
  },
  {
    id: "claude-3-7-sonnet",
    name: "Claude 3.7 Sonnet",
    provider: "anthropic",
  },
  {
    id: "gpt-4.1",
    name: "GPT-4.1",
    provider: "openai",
  },
];

// Every row here matches "opus" under cmdk's raw subsequence scoring — the
// Sonnet and Qwen ids both carry o-p-u-s in order — but only the Opus row is
// something a user searching "opus" asked for.
const weakMatchModels: ModelDefinition[] = [
  {
    id: "anthropic/claude-opus-4.5",
    name: "Claude Opus 4.5",
    provider: "anthropic",
  },
  {
    id: "anthropic/claude-sonnet-4.5",
    name: "Claude Sonnet 4.5",
    provider: "anthropic",
  },
  {
    id: "qwen/qwen3-coder-plus",
    name: "Qwen3 Coder Plus",
    provider: "qwen",
  },
];

function ControlledModelSelector() {
  const [currentModel, setCurrentModel] = useState(models[0]);
  const [selectedModels, setSelectedModels] = useState<ModelDefinition[]>([
    models[0],
  ]);
  const [multiModelEnabled, setMultiModelEnabled] = useState(false);

  return (
    <ModelSelector
      harnessScope="not-client-run"
      currentModel={currentModel}
      availableModels={models}
      onModelChange={(model) => {
        setCurrentModel(model);
        setSelectedModels([model]);
        setMultiModelEnabled(false);
      }}
      enableMultiModel={true}
      multiModelEnabled={multiModelEnabled}
      selectedModels={selectedModels}
      onSelectedModelsChange={(nextModels) => {
        setSelectedModels(nextModels);
        if (nextModels[0]) {
          setCurrentModel(nextModels[0]);
        }
      }}
      onMultiModelEnabledChange={setMultiModelEnabled}
    />
  );
}

function OpenChangeProbe({
  onOpenChange,
}: {
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <ModelSelector
      harnessScope="not-client-run"
      currentModel={models[0]}
      availableModels={models}
      onModelChange={() => {}}
      onOpenChange={onOpenChange}
      enableMultiModel={true}
      multiModelEnabled={false}
      selectedModels={[models[0]]}
      onSelectedModelsChange={() => {}}
      onMultiModelEnabledChange={() => {}}
    />
  );
}

// Mirrors the shape the reporter hit: the free tier is out of credits and the
// user's Anthropic key exposes the whole BYOK list in SUPPORTED_MODELS order —
// Claude Fable 5 first, and (like every own-provider row) not marked disabled
// even when the key has no access to it.
const byokIntentModels: ModelDefinition[] = [
  {
    id: "anthropic/claude-haiku-4.5",
    name: "Claude Haiku 4.5 (Free)",
    provider: "anthropic",
    hosted: true,
    disabled: true,
    disabledReason: "You're out of credits. Top up or use your own key.",
  },
  { id: "claude-fable-5", name: "Claude Fable 5", provider: "anthropic" },
  { id: "claude-haiku-4-5", name: "Claude Haiku 4.5", provider: "anthropic" },
  { id: "gpt-5-mini", name: "GPT-5 Mini", provider: "openai" },
];

function ProviderIntentControlledModelSelector({
  availableModels = outOfCreditsModels,
  onChange,
}: {
  availableModels?: ModelDefinition[];
  onChange?: (
    model: ModelDefinition,
    options?: { userInitiated?: boolean }
  ) => void;
} = {}) {
  const [currentModel, setCurrentModel] = useState<ModelDefinition>(
    availableModels[0]!
  );

  return (
    <>
      {/* The trigger label can't distinguish the free Haiku row from the BYOK
          one — `compactModelLabel` strips the "(Free)" suffix, so both render
          as "Claude Haiku 4.5" and an assertion on the label would pass even
          if the hand-off never moved. Assert on the id instead. */}
      <span data-testid="current-model-id">{String(currentModel.id)}</span>
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={currentModel}
        availableModels={availableModels}
        onModelChange={(model, options) => {
          setCurrentModel(model);
          onChange?.(model, options);
        }}
        respondToProviderTabIntent
      />
    </>
  );
}

describe("ModelSelector", () => {
  beforeEach(() => {
    pageStore(modelPickerIntentStore).setState({
      openProvidersTabNonce: 0,
      openModelPickerNonce: 0,
      providersTabResponderCount: 0,
    });
    localStorage.clear();
  });

  it("opens in place on the choose-another-model intent and keeps the model", async () => {
    // "Choose another model" on a chat too long for its model: the user picks
    // the replacement, so the picker opens without switching anything.
    render(<ProviderIntentControlledModelSelector />);
    const before = screen.getByTestId("current-model-id").textContent ?? "";

    act(() => {
      pageStore(modelPickerIntentStore).getState().requestOpenModelPicker();
    });

    await waitFor(() => {
      expect(screen.getByPlaceholderText("Search models")).toBeInTheDocument();
    });
    expect(screen.getByTestId("current-model-id")).toHaveTextContent(before);
  });

  it("registers as a providers-tab responder only while opted in", () => {
    // The out-of-credits dialog reads this count to decide between opening
    // the picker in place and navigating to the org's AI providers page, so
    // dropping the prop must show up here rather than as a silent no-op.
    const opted = render(<ProviderIntentControlledModelSelector />);
    expect(
      pageStore(modelPickerIntentStore).getState().providersTabResponderCount
    ).toBe(1);
    opted.unmount();
    expect(
      pageStore(modelPickerIntentStore).getState().providersTabResponderCount
    ).toBe(0);

    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={models[0]!}
        availableModels={models}
        onModelChange={vi.fn()}
      />
    );
    expect(
      pageStore(modelPickerIntentStore).getState().providersTabResponderCount
    ).toBe(0);
  });

  it("keeps the popover open when multiple models are enabled", async () => {
    const user = userEvent.setup();

    render(<ControlledModelSelector />);

    await user.click(screen.getByRole("button", { name: /gpt-4\.1/i }));
    expect(screen.getByPlaceholderText("Search models")).toBeInTheDocument();

    await user.click(
      screen.getByRole("switch", { name: "Use multiple models" })
    );

    expect(screen.getByPlaceholderText("Search models")).toBeInTheDocument();
    expect(screen.getByText("Multiple models")).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "Use multiple models" })
    ).toHaveAttribute("aria-checked", "true");
  });

  it("does not show the removed multi-model helper tooltip", async () => {
    const user = userEvent.setup();

    render(<ControlledModelSelector />);

    await user.click(screen.getByRole("button", { name: /gpt-4\.1/i }));
    await user.hover(screen.getByText("Multiple models"));

    expect(
      screen.queryByText(
        /Compare up to 3 models in one composer\. The first in your selection runs first\./i
      )
    ).not.toBeInTheDocument();
  });

  it("does not re-emit open state when only the callback prop changes", async () => {
    const user = userEvent.setup();
    const firstCallback = vi.fn();
    const secondCallback = vi.fn();

    const { rerender } = render(
      <OpenChangeProbe onOpenChange={firstCallback} />
    );

    await user.click(screen.getByRole("button", { name: /gpt-4\.1/i }));

    expect(firstCallback).toHaveBeenCalledWith(true);
    firstCallback.mockClear();

    rerender(<OpenChangeProbe onOpenChange={secondCallback} />);

    expect(secondCallback).not.toHaveBeenCalledWith(true);
  });

  it("stays open when parent props switch into multi-model mode", async () => {
    const user = userEvent.setup();
    const onModelChange = vi.fn();
    const onSelectedModelsChange = vi.fn();
    const onMultiModelEnabledChange = vi.fn();

    const { rerender } = render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={models[0]}
        availableModels={models}
        onModelChange={onModelChange}
        enableMultiModel={true}
        multiModelEnabled={false}
        selectedModels={[models[0]]}
        onSelectedModelsChange={onSelectedModelsChange}
        onMultiModelEnabledChange={onMultiModelEnabledChange}
      />
    );

    await user.click(screen.getByRole("button", { name: /gpt-4\.1/i }));
    expect(screen.getByPlaceholderText("Search models")).toBeInTheDocument();

    rerender(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={models[0]}
        availableModels={models}
        onModelChange={onModelChange}
        enableMultiModel={true}
        multiModelEnabled={true}
        selectedModels={[models[0], models[1]]}
        onSelectedModelsChange={onSelectedModelsChange}
        onMultiModelEnabledChange={onMultiModelEnabledChange}
      />
    );

    expect(screen.getByPlaceholderText("Search models")).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "Use multiple models" })
    ).toHaveAttribute("aria-checked", "true");
    const trigger = screen.getByTestId("model-selector-trigger");
    expect(trigger).toHaveTextContent("GPT-4.1");
    expect(trigger).toHaveTextContent("Claude 3.7 Sonnet");
    expect(trigger).not.toHaveTextContent("+1");
    expect(screen.getAllByText("Claude 3.7 Sonnet").length).toBeGreaterThan(0);
  });

  it("hides provider headings that have no model matching the search", async () => {
    const user = userEvent.setup();

    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={searchModels[0]}
        availableModels={searchModels}
        onModelChange={() => {}}
      />
    );

    await user.click(screen.getByTestId("model-selector-trigger"));
    expect(screen.getByText("Anthropic")).toBeInTheDocument();
    expect(screen.getByText("OpenAI")).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText("Search models"), "opus");

    await waitFor(() => {
      expect(screen.queryByText("OpenAI")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Anthropic")).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: /claude opus 4\.5/i })
    ).toBeInTheDocument();
  });

  it("hides every provider heading when nothing matches the search", async () => {
    const user = userEvent.setup();

    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={searchModels[0]}
        availableModels={searchModels}
        onModelChange={() => {}}
      />
    );

    await user.click(screen.getByTestId("model-selector-trigger"));
    await user.type(
      screen.getByPlaceholderText("Search models"),
      "zzzznomatch"
    );

    await waitFor(() => {
      expect(screen.getByText('No models match "zzzznomatch".')).toBeInTheDocument();
    });
    expect(screen.queryByText("Anthropic")).not.toBeInTheDocument();
    expect(screen.queryByText("OpenAI")).not.toBeInTheDocument();
  });

  it("restores hidden provider headings when the search is cleared", async () => {
    const user = userEvent.setup();

    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={searchModels[0]}
        availableModels={searchModels}
        onModelChange={() => {}}
      />
    );

    await user.click(screen.getByTestId("model-selector-trigger"));
    const input = screen.getByPlaceholderText("Search models");

    await user.type(input, "opus");
    await waitFor(() => {
      expect(screen.queryByText("OpenAI")).not.toBeInTheDocument();
    });

    await user.clear(input);

    await waitFor(() => {
      expect(screen.getByText("OpenAI")).toBeInTheDocument();
    });
    expect(screen.getByText("Anthropic")).toBeInTheDocument();
  });

  it("drops rows that only match the search as a scattered subsequence", async () => {
    const user = userEvent.setup();

    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={weakMatchModels[0]}
        availableModels={weakMatchModels}
        onModelChange={() => {}}
      />
    );

    await user.click(screen.getByTestId("model-selector-trigger"));
    await user.type(screen.getByPlaceholderText("Search models"), "opus");

    await waitFor(() => {
      expect(
        screen.queryByRole("option", { name: /claude sonnet 4\.5/i })
      ).not.toBeInTheDocument();
    });
    expect(
      screen.queryByRole("option", { name: /qwen3 coder plus/i })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: /claude opus 4\.5/i })
    ).toBeInTheDocument();
  });

  it("hides a provider heading whose only match is a weak one", async () => {
    const user = userEvent.setup();

    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={weakMatchModels[0]}
        availableModels={weakMatchModels}
        onModelChange={() => {}}
      />
    );

    await user.click(screen.getByTestId("model-selector-trigger"));
    expect(screen.getByText("Qwen")).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText("Search models"), "opus");

    await waitFor(() => {
      expect(screen.queryByText("Qwen")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Anthropic")).toBeInTheDocument();
  });

  it("keeps every row of a multi-word search that names one model", async () => {
    const user = userEvent.setup();

    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={weakMatchModels[0]}
        availableModels={weakMatchModels}
        onModelChange={() => {}}
      />
    );

    await user.click(screen.getByTestId("model-selector-trigger"));
    await user.type(
      screen.getByPlaceholderText("Search models"),
      "claude opus 4.5"
    );

    await waitFor(() => {
      expect(
        screen.queryByRole("option", { name: /claude sonnet 4\.5/i })
      ).not.toBeInTheDocument();
    });
    expect(
      screen.getByRole("option", { name: /claude opus 4\.5/i })
    ).toBeInTheDocument();
  });

  it("selects an enabled provider model when the BYOK intent opens providers", async () => {
    render(<ProviderIntentControlledModelSelector />);

    act(() => {
      pageStore(modelPickerIntentStore).getState().requestOpenProvidersTab();
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /gpt-5 mini/i })).toBeVisible();
    });

    expect(screen.getByPlaceholderText("Search models")).toBeInTheDocument();
    expect(screen.getByText("OpenAI")).toBeInTheDocument();
    expect(screen.queryByText("Anthropic")).not.toBeInTheDocument();
  });

  // BACK2-628: the hand-off used to take the first row of the "Your providers"
  // list, which is Claude Fable 5 — a model the reporter's Anthropic key had
  // no access to, so their first tool call failed every chat.
  it("does not fall to the first own-provider row on the BYOK intent", async () => {
    render(
      <ProviderIntentControlledModelSelector
        availableModels={byokIntentModels}
      />
    );

    act(() => {
      pageStore(modelPickerIntentStore).getState().requestOpenProvidersTab();
    });

    // The BYOK Haiku, not `anthropic/claude-haiku-4.5` (the disabled free row
    // it started on) and not `claude-fable-5` (the first own-provider row).
    await waitFor(() => {
      expect(screen.getByTestId("current-model-id")).toHaveTextContent(
        "claude-haiku-4-5"
      );
    });
  });

  it("restores the last own-provider model on the BYOK intent", async () => {
    localStorage.setItem("mcp-inspector-last-own-provider-model", "gpt-5-mini");

    render(
      <ProviderIntentControlledModelSelector
        availableModels={byokIntentModels}
      />
    );

    act(() => {
      pageStore(modelPickerIntentStore).getState().requestOpenProvidersTab();
    });

    await waitFor(() => {
      expect(screen.getByTestId("current-model-id")).toHaveTextContent(
        "gpt-5-mini"
      );
    });
  });

  // The remembered own-provider model must only move when the user picks one.
  // A history session or an eval hand-off restores through the same callback,
  // and letting those write would re-aim the next hand-off at whatever that
  // thread happened to run on.
  it("does not mark the BYOK hand-off as a user pick", async () => {
    const onChange = vi.fn();

    render(
      <ProviderIntentControlledModelSelector
        availableModels={byokIntentModels}
        onChange={onChange}
      />
    );

    act(() => {
      pageStore(modelPickerIntentStore).getState().requestOpenProvidersTab();
    });

    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(onChange.mock.calls[0]?.[1]?.userInitiated).toBeFalsy();
  });

  it("marks a pick from the menu as user-initiated", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    render(
      <ProviderIntentControlledModelSelector
        availableModels={byokIntentModels}
        onChange={onChange}
      />
    );

    // Own-provider rows live behind the "Your providers" tab, which the
    // out-of-credits intent is what opens. That hand-off is the first call;
    // the menu click below is the one under test.
    act(() => {
      pageStore(modelPickerIntentStore).getState().requestOpenProvidersTab();
    });
    await user.click(
      await screen.findByRole("option", { name: /gpt-5 mini/i })
    );

    await waitFor(() => expect(onChange.mock.calls.length).toBeGreaterThan(1));
    const lastCall = onChange.mock.calls.at(-1);
    expect(String(lastCall?.[0]?.id)).toBe("gpt-5-mini");
    expect(lastCall?.[1]?.userInitiated).toBe(true);
  });

  it("leaves an own-provider selection alone when the BYOK intent fires", async () => {
    const onModelChange = vi.fn();

    render(
      <ModelSelector
        harnessScope="not-client-run"
        // Already on their own key — the reporter's state after manually
        // picking Haiku. Re-selecting here is what made the choice look
        // like it never stuck.
        currentModel={byokIntentModels[2]!}
        availableModels={byokIntentModels}
        onModelChange={onModelChange}
        respondToProviderTabIntent
      />
    );

    act(() => {
      pageStore(modelPickerIntentStore).getState().requestOpenProvidersTab();
    });

    await waitFor(() => {
      expect(screen.getByPlaceholderText("Search models")).toBeInTheDocument();
    });
    expect(onModelChange).not.toHaveBeenCalled();
  });

  it("hands off to org models from the Your providers footer", async () => {
    const user = userEvent.setup();
    const onManageOrgProviders = vi.fn();

    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={byokIntentModels[1]!}
        availableModels={byokIntentModels}
        onModelChange={() => {}}
        onManageOrgProviders={onManageOrgProviders}
      />
    );

    await user.click(screen.getByTestId("model-selector-trigger"));

    const footer = await screen.findByRole("button", {
      name: /manage organization models/i,
    });
    await user.click(footer);

    expect(onManageOrgProviders).toHaveBeenCalledTimes(1);
    // Left mounted, the popover would float over whatever the handler navigates
    // to.
    await waitFor(() => {
      expect(
        screen.queryByPlaceholderText("Search models")
      ).not.toBeInTheDocument();
    });
  });

  // Members who can't open org settings would only reach the access-restricted
  // screen, so the caller omits the handler and the footer goes with it.
  it("omits the footer when the viewer can't manage org models", async () => {
    const user = userEvent.setup();

    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={byokIntentModels[1]!}
        availableModels={byokIntentModels}
        onModelChange={() => {}}
      />
    );

    await user.click(screen.getByTestId("model-selector-trigger"));

    expect(await screen.findByText("Your providers")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /manage organization models/i })
    ).not.toBeInTheDocument();
  });

  // The people who need the hand-off most have no keys at all, and the tab
  // used to be hidden entirely until the configured list was non-empty.
  it("keeps the providers tab reachable with no keys configured", async () => {
    const user = userEvent.setup();
    const onManageOrgProviders = vi.fn();
    const freeOnly = byokIntentModels.filter((model) => model.hosted);

    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={freeOnly[0]!}
        availableModels={freeOnly}
        onModelChange={() => {}}
        onManageOrgProviders={onManageOrgProviders}
      />
    );

    await user.click(screen.getByTestId("model-selector-trigger"));
    await user.click(await screen.findByText("Your providers"));

    expect(await screen.findByText("No provider keys yet.")).toBeVisible();
    // cmdk's Empty would otherwise claim the search found nothing.
    expect(screen.queryByText("No matching models.")).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /manage organization models/i })
    );
    expect(onManageOrgProviders).toHaveBeenCalledTimes(1);
  });

  // A harness host none of the rows runs on: the stand-in says why, never
  // "No matching models", and the hand-off to add a key stays.
  it("explains a harness host's empty list and keeps the hand-off", async () => {
    const user = userEvent.setup();
    const onManageOrgProviders = vi.fn();

    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={noRunnableHarnessModel("claude-code")}
        availableModels={[]}
        onModelChange={() => {}}
        onManageOrgProviders={onManageOrgProviders}
      />
    );

    await user.click(screen.getByTestId("model-selector-trigger"));

    expect(
      await screen.findByText(
        "Claude Code runs MCPJam models, your organization's Anthropic key, or a custom provider that serves Anthropic Messages. Set one up in Organization models."
      )
    ).toBeVisible();
    expect(screen.queryByText("No matching models.")).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: /manage organization models/i })
    );
    expect(onManageOrgProviders).toHaveBeenCalledTimes(1);
  });

  it("keeps the providers tab hidden with no keys and no hand-off", async () => {
    const user = userEvent.setup();
    const freeOnly = byokIntentModels.filter((model) => model.hosted);

    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={freeOnly[0]!}
        availableModels={freeOnly}
        onModelChange={() => {}}
      />
    );

    await user.click(screen.getByTestId("model-selector-trigger"));

    expect(
      await screen.findByRole("option", { name: /claude haiku/i })
    ).toBeVisible();
    expect(screen.queryByText("Your providers")).not.toBeInTheDocument();
  });

  it("keeps the footer out of the free models tab", async () => {
    const user = userEvent.setup();

    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={byokIntentModels[0]!}
        availableModels={byokIntentModels}
        onModelChange={() => {}}
        onManageOrgProviders={() => {}}
      />
    );

    await user.click(screen.getByTestId("model-selector-trigger"));

    expect(await screen.findByText("Free models")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /manage organization models/i })
    ).not.toBeInTheDocument();
  });
});

// The threshold in `modelFilter` is calibrated against cmdk's scoring, so a
// cmdk bump that reshapes `defaultFilter` can silently loosen or break search.
// These pin the band it was measured on: across the 173-model hosted catalog,
// real matches scored 0.891 or better and incidental subsequence hits topped
// out at 0.166, with the tightest junk being "gpt" against Glm 5 Turbo.
describe("modelFilter", () => {
  const opus = "Claude Opus 4.5 Anthropic anthropic/claude-opus-4.5";
  const sonnet = "Claude Sonnet 4.5 Anthropic anthropic/claude-sonnet-4.5";
  const glm = "Glm 5 Turbo Zhipu AI z-ai/glm-5-turbo";
  const geminiPro =
    "Gemini 3.1 Pro Preview Google google/gemini-3.1-pro-preview";

  it("scores real matches far above the incidental ones", () => {
    expect(defaultFilter(opus, "opus")).toBeGreaterThanOrEqual(0.89);
    expect(defaultFilter(sonnet, "opus")).toBeLessThan(0.17);
    expect(defaultFilter(glm, "gpt")).toBeLessThan(0.17);
  });

  it("keeps real matches and zeroes the incidental ones", () => {
    expect(modelFilter(opus, "opus")).toBeGreaterThan(0);
    expect(modelFilter(sonnet, "opus")).toBe(0);
    expect(modelFilter(glm, "gpt")).toBe(0);
  });

  it("keeps a multi-word query that cmdk scores below the threshold", () => {
    expect(defaultFilter(geminiPro, "gemini 3 pro")).toBeLessThan(0.3);
    expect(modelFilter(geminiPro, "gemini 3 pro")).toBeGreaterThan(0);
  });

  it("preserves cmdk's ranking for the matches it keeps", () => {
    expect(modelFilter(opus, "opus")).toBe(defaultFilter(opus, "opus"));
  });
});

describe("model routing selection", () => {
  it.each(["openai", "openrouter"])(
    "switches a hosted id to the %s BYOK row",
    async (provider) => {
      const user = userEvent.setup();
      const hosted: ModelDefinition = {
        id: "openai/gpt-5-nano",
        name: "Hosted GPT",
        provider: "openai",
        hosted: true,
      };
      const byok: ModelDefinition = {
        ...hosted,
        name: "Own GPT",
        provider,
        hosted: false,
      };
      const onModelChange = vi.fn();
      render(
        <ModelSelector
          harnessScope="not-client-run"
          currentModel={hosted}
          availableModels={[hosted, byok]}
          onModelChange={onModelChange}
        />,
      );
      await user.click(screen.getByTestId("model-selector-trigger"));
      await user.click(await screen.findByText("Your providers"));
      await user.click(await screen.findByText("Own GPT"));
      expect(onModelChange).toHaveBeenCalledWith(byok, { userInitiated: true });
    },
  );
});

describe("catalog observations", () => {
  const OBSERVED_AT = 1_790_000_000_000;
  const toolLess: ModelDefinition = {
    id: "openai/gpt-5.6-luna",
    name: "GPT-5.6 Luna",
    provider: "openai",
    hosted: true,
    releasedAt: 3_000,
    catalogObservedAt: OBSERVED_AT,
    observations: { tools: { status: "unsupported", source: "gateway-catalog" } },
  };
  const unverified: ModelDefinition = {
    id: "openai/gpt-new",
    name: "GPT New",
    provider: "openai",
    hosted: true,
    releasedAt: 2_000,
    catalogObservedAt: OBSERVED_AT,
  };
  const verified: ModelDefinition = {
    id: "openai/gpt-4o",
    name: "GPT-4o",
    provider: "openai",
    hosted: true,
    releasedAt: 1_000,
    deprecatedAt: Date.UTC(2027, 2, 3),
    catalogObservedAt: OBSERVED_AT,
    observations: { tools: { status: "supported", source: "gateway-catalog" } },
  };
  const legacy: ModelDefinition = {
    id: "openai/gpt-legacy",
    name: "GPT Legacy",
    provider: "openai",
    hosted: true,
  };
  const catalog = [legacy, verified, unverified, toolLess];

  const option = (name: RegExp) => screen.getByRole("option", { name });

  it("can turn off comparison when filtering leaves one model", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={verified}
        availableModels={[verified, toolLess]}
        onModelChange={vi.fn()}
        enableMultiModel
        multiModelEnabled
        selectedModels={[verified]}
        onSelectedModelsChange={vi.fn()}
        onMultiModelEnabledChange={onToggle}
      />
    );
    await user.click(screen.getByTestId("model-selector-trigger"));
    await user.click(screen.getByRole("switch", { name: "Use multiple models" }));
    expect(onToggle).toHaveBeenCalledWith(false);
  });

  it("closes the effort menu when a selected model loses tool support", async () => {
    const user = userEvent.setup();
    const picker = (model: ModelDefinition) => (
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={verified}
        availableModels={[model, legacy]}
        onModelChange={vi.fn()}
        enableMultiModel
        multiModelEnabled
        selectedModels={[verified, legacy]}
        onSelectedModelsChange={vi.fn()}
        onMultiModelEnabledChange={vi.fn()}
        rowEfforts={() => ({ levels: ["low", "high"] })}
        onModelEffortSelect={vi.fn()}
      />
    );
    const { rerender } = render(picker(verified));
    await user.click(screen.getByTestId("model-selector-trigger"));
    await user.click(option(/gpt-4o/i));
    expect(await screen.findByTestId("model-effort-menu")).toBeInTheDocument();
    rerender(picker({ ...verified, observations: toolLess.observations }));
    expect(screen.queryByTestId("model-effort-menu")).toBeNull();
    expect(option(/gpt-4o/i)).not.toHaveAttribute("aria-haspopup");
  });

  it("lists a provider's models newest first, undated last, and tags retiring ones", async () => {
    const user = userEvent.setup();
    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={verified}
        availableModels={catalog}
        onModelChange={vi.fn()}
      />
    );
    await user.click(screen.getByTestId("model-selector-trigger"));

    const names = screen
      .getAllByRole("option")
      .map((row) => row.textContent ?? "");
    expect(names.map((text) => text.replace(/^openai/, ""))).toEqual([
      "GPT New",
      "GPT-4oRetiring Mar 3, 2027",
      "GPT Legacy",
    ]);
    expect(screen.queryByText("Not verified")).not.toBeInTheDocument();
  });

  it("hides unsupported models in plain chat, including search, without changing a saved pick", async () => {
    const user = userEvent.setup();
    const onModelChange = vi.fn();
    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={toolLess}
        availableModels={catalog}
        onModelChange={onModelChange}
        workload="chat"
      />
    );
    const trigger = screen.getByTestId("model-selector-trigger");
    expect(trigger).toHaveTextContent(toolLess.name);
    await user.click(trigger);
    expect(screen.queryByRole("option", { name: /luna/i })).toBeNull();
    await user.type(screen.getByPlaceholderText("Search models"), "luna");
    expect(screen.queryByRole("option")).toBeNull();
    expect(onModelChange).not.toHaveBeenCalled();
  });

  it("hides unsupported models and disables unverified models for eval targets", async () => {
    const user = userEvent.setup();
    const onModelChange = vi.fn();
    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={verified}
        availableModels={catalog}
        onModelChange={onModelChange}
        workload="evalTarget"
      />
    );
    await user.click(screen.getByTestId("model-selector-trigger"));

    expect(screen.queryByRole("option", { name: /luna/i })).toBeNull();
    expect(option(/gpt new/i)).toHaveAttribute("aria-disabled", "true");
    expect(option(/gpt new/i)).toHaveTextContent("Not verified");
    // A row from a catalog without observations stays selectable.
    expect(option(/gpt legacy/i)).not.toHaveAttribute("aria-disabled", "true");

    await user.click(option(/gpt new/i));
    expect(onModelChange).not.toHaveBeenCalled();
    await user.click(option(/gpt legacy/i));
    expect(onModelChange).toHaveBeenCalledWith(legacy, { userInitiated: true });
  });

  it("allows an unverified model in MCP chat, tagged not verified", async () => {
    const user = userEvent.setup();
    const onModelChange = vi.fn();
    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={verified}
        availableModels={catalog}
        onModelChange={onModelChange}
        workload="mcpChat"
      />
    );
    await user.click(screen.getByTestId("model-selector-trigger"));

    expect(screen.queryByRole("option", { name: /luna/i })).toBeNull();
    expect(option(/gpt new/i)).not.toHaveAttribute("aria-disabled", "true");
    expect(option(/gpt new/i)).toHaveTextContent("Not verified");

    await user.click(option(/gpt new/i));
    expect(onModelChange).toHaveBeenCalledWith(
      expect.objectContaining({ id: "openai/gpt-new" }),
      { userInitiated: true }
    );
  });

  it("shows when the hosted catalog was last updated", async () => {
    const user = userEvent.setup();
    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={verified}
        availableModels={catalog}
        onModelChange={vi.fn()}
      />
    );
    await user.click(screen.getByTestId("model-selector-trigger"));

    expect(
      screen.getByTestId("model-selector-catalog-freshness")
    ).toHaveTextContent("Catalog updated Sep 21, 2026");
  });

  it("shows no freshness line for a catalog without observation times", async () => {
    const user = userEvent.setup();
    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={legacy}
        availableModels={[legacy]}
        onModelChange={vi.fn()}
      />
    );
    await user.click(screen.getByTestId("model-selector-trigger"));

    expect(screen.getByRole("option", { name: /gpt legacy/i })).toBeVisible();
    expect(
      screen.queryByTestId("model-selector-catalog-freshness")
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/catalog updated/i)).not.toBeInTheDocument();
  });
});

describe("multi-select rows are keyed by source and connection", () => {
  const hosted: ModelDefinition = {
    id: "openai/gpt-4o",
    name: "Hosted GPT-4o",
    provider: "openai",
    hosted: true,
  };
  const orgTwin: ModelDefinition = {
    id: "openai/gpt-4o",
    name: "Org GPT-4o",
    provider: "openrouter",
    hosted: false,
    orgProvider: { providerKey: "openrouter", id: "orgprov_1" },
  };

  it("checks only the selected row of two with the same id, and adds the other", async () => {
    const user = userEvent.setup();
    const onSelectedModelsChange = vi.fn();
    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={orgTwin}
        availableModels={[hosted, orgTwin]}
        onModelChange={vi.fn()}
        multiModelEnabled
        selectedModels={[orgTwin]}
        onSelectedModelsChange={onSelectedModelsChange}
      />
    );
    await user.click(screen.getByTestId("model-selector-trigger"));
    expect(
      screen.getByRole("option", { name: /Org GPT-4o/ })
    ).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByText("Free models"));
    const hostedRow = screen.getByRole("option", { name: /Hosted GPT-4o/ });
    expect(hostedRow).toHaveAttribute("aria-checked", "false");
    await user.click(hostedRow);
    expect(onSelectedModelsChange).toHaveBeenCalledWith([orgTwin, hosted]);
  });

  it("empties the selection only when the surface allows it", async () => {
    const user = userEvent.setup();
    const onSelectedModelsChange = vi.fn();
    const { rerender } = render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={hosted}
        availableModels={[hosted]}
        onModelChange={vi.fn()}
        multiModelEnabled
        selectedModels={[hosted]}
        onSelectedModelsChange={onSelectedModelsChange}
      />
    );
    await user.click(screen.getByTestId("model-selector-trigger"));
    await user.click(screen.getByRole("option", { name: /Hosted GPT-4o/ }));
    expect(onSelectedModelsChange).not.toHaveBeenCalled();

    rerender(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={hosted}
        availableModels={[hosted]}
        onModelChange={vi.fn()}
        multiModelEnabled
        selectedModels={[hosted]}
        onSelectedModelsChange={onSelectedModelsChange}
        allowEmptySelection
      />
    );
    await user.click(screen.getByRole("option", { name: /Hosted GPT-4o/ }));
    expect(onSelectedModelsChange).toHaveBeenCalledWith([]);
  });

  it("lists extra options above the models and applies a surface lock and tag", async () => {
    const user = userEvent.setup();
    const onDefaults = vi.fn();
    const onSelectedModelsChange = vi.fn();
    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={hosted}
        availableModels={[hosted]}
        onModelChange={vi.fn()}
        multiModelEnabled
        selectedModels={[]}
        allowEmptySelection
        onSelectedModelsChange={onSelectedModelsChange}
        extraOptions={[
          {
            id: "defaults",
            label: "Client defaults",
            checked: true,
            onSelect: onDefaults,
          },
        ]}
        rowDisabledReason={() => "Over the run budget"}
        rowTag={() => "Custom tag"}
      />
    );
    await user.click(screen.getByTestId("model-selector-trigger"));
    const options = screen.getAllByRole("option");
    expect(options[0]).toHaveTextContent("Client defaults");
    expect(options[0]).toHaveAttribute("aria-checked", "true");
    await user.click(options[0]!);
    expect(onDefaults).toHaveBeenCalledTimes(1);
    expect(screen.getByPlaceholderText("Search models")).toBeInTheDocument();

    const row = screen.getByRole("option", { name: /Hosted GPT-4o/ });
    expect(row).toHaveAttribute("aria-disabled", "true");
    expect(row).toHaveTextContent("Custom tag");
  });
});

describe("per-row efforts", () => {
  const gpt = models[0]!;
  const claude = models[1]!;

  it("multi-select: a model's efforts toggle model × effort picks and the menu stays open", async () => {
    const onModelEffortSelect = vi.fn();
    const onRemovePickedEntry = vi.fn();
    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={gpt}
        availableModels={models}
        onModelChange={vi.fn()}
        enableMultiModel
        multiModelEnabled
        selectedModels={[gpt, claude]}
        onSelectedModelsChange={vi.fn()}
        onMultiModelEnabledChange={vi.fn()}
        rowEfforts={(model) =>
          model.id === gpt.id
            ? {
                levels: ["none", "low", "high"],
                isPicked: (effort) => effort === "low" || effort === "high",
              }
            : undefined
        }
        onModelEffortSelect={onModelEffortSelect}
        pickedEntries={[
          { key: "gpt-low", model: gpt, label: "GPT-4.1 · Low" },
          { key: "gpt-high", model: gpt, label: "GPT-4.1 · High" },
          { key: "claude", model: claude, label: "Claude 3.7 Sonnet" },
        ]}
        onRemovePickedEntry={onRemovePickedEntry}
      />,
    );
    await userEvent.click(screen.getByTestId("model-selector-trigger"));
    // One chip per pick: the same model twice, at two efforts.
    expect(screen.getByText("GPT-4.1 · Low")).toBeInTheDocument();
    expect(screen.getByText("GPT-4.1 · High")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("option", { name: /GPT-4\.1/ }));
    const menu = await screen.findByTestId("model-effort-menu");
    const item = (name: string) =>
      Array.from(menu.querySelectorAll("button")).find(
        (button) => button.textContent === name,
      )!;
    // Default and None are both offered; picked levels are checked. At the
    // limit of three, an unpicked level can't join.
    expect(item("Default")).toBeDisabled();
    expect(item("None")).toBeDisabled();
    expect(item("Low")).toHaveAttribute("aria-checked", "true");
    expect(item("Low")).toHaveAttribute("role", "menuitemcheckbox");

    await userEvent.click(item("High"));
    expect(onModelEffortSelect).toHaveBeenCalledWith(gpt, "high");
    // A toggle keeps the menu open for more picks.
    expect(screen.getByTestId("model-effort-menu")).toBeInTheDocument();
  });

  it("single-select: picking an effort picks the model and closes the menu", async () => {
    const onModelEffortSelect = vi.fn();
    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={claude}
        availableModels={models}
        onModelChange={vi.fn()}
        rowEfforts={(model) =>
          model.id === gpt.id ? { levels: ["none", "low", "high"] } : undefined
        }
        onModelEffortSelect={onModelEffortSelect}
      />,
    );
    await userEvent.click(screen.getByTestId("model-selector-trigger"));
    await userEvent.click(screen.getByRole("option", { name: /GPT-4\.1/ }));
    const menu = await screen.findByTestId("model-effort-menu");
    const none = Array.from(menu.querySelectorAll("button")).find(
      (button) => button.textContent === "None",
    )!;
    await userEvent.click(none);
    expect(onModelEffortSelect).toHaveBeenCalledWith(gpt, "none");
    await waitFor(() =>
      expect(screen.queryByTestId("model-effort-menu")).toBeNull(),
    );
  });
});

describe("ModelSelector — organization requires its own keys", () => {
  const placeholder: ModelDefinition = {
    id: "",
    name: "No model available",
    provider: "custom",
    disabled: true,
    disabledReason: "Choose a model from an organization provider.",
  };
  const savedHosted: ModelDefinition = {
    id: "anthropic/claude-haiku-4.5",
    name: "Claude Haiku 4.5",
    provider: "anthropic",
    hosted: true,
    disabled: true,
    disabledReason: "Choose a model from an organization provider.",
  };
  const orgModel: ModelDefinition = {
    id: "claude-sonnet-4-5",
    name: "Claude Sonnet 4.5",
    provider: "anthropic",
    hosted: false,
    orgProvider: { providerKey: "anthropic", id: "conn_1" },
  };

  it("offers an admin Add a provider when no organization model exists", async () => {
    const user = userEvent.setup();
    const onManageOrgProviders = vi.fn();

    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={placeholder}
        availableModels={[]}
        onModelChange={() => {}}
        onManageOrgProviders={onManageOrgProviders}
        requireOrgKeys
      />,
    );

    await user.click(screen.getByTestId("model-selector-trigger"));
    expect(
      await screen.findByTestId("model-selector-org-keys-empty"),
    ).toBeVisible();
    expect(screen.queryByText("No matching models.")).not.toBeInTheDocument();
    expect(screen.queryByText("Free models")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add a provider" }));
    expect(onManageOrgProviders).toHaveBeenCalledTimes(1);
  });

  // A harness host under the policy runs only on an organization connection
  // to its own vendor: the empty state names that vendor, once, with the fix.
  it("names the harness's organization vendor when nothing can run it", async () => {
    const user = userEvent.setup();
    const onManageOrgProviders = vi.fn();

    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={noRunnableHarnessModel("codex", {
          requireOrgKeys: true,
        })}
        availableModels={[]}
        onModelChange={() => {}}
        onManageOrgProviders={onManageOrgProviders}
        requireOrgKeys
      />,
    );

    await user.click(screen.getByTestId("model-selector-trigger"));
    const empty = await screen.findByTestId("model-selector-org-keys-empty");
    expect(empty).toHaveTextContent(
      "This organization requires its own provider keys, so Codex runs only on an organization OpenAI provider or a custom provider that serves Responses.",
    );
    expect(empty).not.toHaveTextContent(/MCPJam models/);
    expect(
      screen.getAllByText(/runs only on an organization OpenAI provider/),
    ).toHaveLength(1);
    expect(screen.queryByText("No matching models.")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add a provider" }));
    expect(onManageOrgProviders).toHaveBeenCalledTimes(1);
  });

  it("tells a member to ask an organization admin, warning about a saved model only on the trigger", async () => {
    const user = userEvent.setup();

    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={savedHosted}
        availableModels={[savedHosted]}
        onModelChange={() => {}}
        requireOrgKeys
      />,
    );

    const trigger = screen.getByTestId("model-selector-trigger");
    expect(trigger).toHaveAccessibleName(
      "Choose an organization model",
    );
    expect(trigger).not.toHaveTextContent("Claude Haiku 4.5");
    expect(
      screen.getByTestId("model-selector-trigger-org-keys-warning"),
    ).toBeInTheDocument();

    await user.click(trigger);
    expect(
      await screen.findByText("Ask an organization admin to add one."),
    ).toBeVisible();
    expect(
      screen.queryByRole("option", { name: /Claude Haiku 4.5/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add a provider" }),
    ).not.toBeInTheDocument();
  });

  it("lists organization models only: no free/providers split and no saved hosted row", async () => {
    const user = userEvent.setup();

    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={savedHosted}
        availableModels={[orgModel, savedHosted]}
        onModelChange={() => {}}
        requireOrgKeys
      />,
    );

    await user.click(screen.getByTestId("model-selector-trigger"));
    expect(
      await screen.findByRole("option", { name: /Claude Sonnet 4.5/ }),
    ).toBeVisible();
    expect(screen.getAllByRole("option")).toHaveLength(1);
    // One provider heading: the hosted row no longer adds a second one.
    expect(screen.getAllByText("Anthropic")).toHaveLength(1);
    expect(screen.queryByText("Your providers")).not.toBeInTheDocument();
    expect(screen.queryByText("Free models")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("model-selector-org-keys-empty"),
    ).not.toBeInTheDocument();
  });

  it("hides the saved hosted model name in both compare picker states", async () => {
    const user = userEvent.setup();
    const otherOrgModel = {
      ...orgModel,
      id: "claude-opus-4-5",
      name: "Claude Opus 4.5",
    };
    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={savedHosted}
        availableModels={[savedHosted, orgModel, otherOrgModel]}
        onModelChange={vi.fn()}
        requireOrgKeys
        enableMultiModel
        multiModelEnabled
        selectedModels={[savedHosted, orgModel]}
        onSelectedModelsChange={vi.fn()}
        onMultiModelEnabledChange={vi.fn()}
      />,
    );

    const trigger = screen.getByTestId("model-selector-trigger");
    expect(trigger).toHaveTextContent("Choose an organization model");
    expect(trigger).not.toHaveTextContent(savedHosted.name);

    await user.click(trigger);
    expect(
      screen.getByRole("button", { name: "Choose an organization model" }),
    ).toBeVisible();
    expect(screen.queryByText(savedHosted.name)).not.toBeInTheDocument();
  });

  it("shows an allowed organization model on the trigger as usual", () => {
    render(
      <ModelSelector
        harnessScope="not-client-run"
        currentModel={orgModel}
        availableModels={[orgModel]}
        onModelChange={() => {}}
        requireOrgKeys
      />,
    );
    expect(
      screen.queryByTestId("model-selector-trigger-org-keys-warning"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("model-selector-trigger")).toHaveTextContent(
      "Claude Sonnet 4.5",
    );
  });
});

describe("ModelSelector harness scope", () => {
  const harnessModels = [
    { id: "openai/gpt-5.5", name: "GPT-5.5", provider: "openai", hosted: true },
    {
      id: "openai/gpt-5.6-luna",
      name: "GPT-5.6 Luna",
      provider: "openai",
      hosted: true,
    },
  ] as ModelDefinition[];
  const option = (name: RegExp) => screen.getByRole("option", { name });
  const open = async (
    harnessScope: Parameters<typeof ModelSelector>[0]["harnessScope"],
  ) => {
    const user = userEvent.setup();
    render(
      <ModelSelector
        harnessScope={harnessScope}
        currentModel={harnessModels[0]!}
        availableModels={harnessModels}
        onModelChange={() => {}}
        onAddProvider={null}
      />,
    );
    await user.click(screen.getByTestId("model-selector-trigger"));
  };

  it("disables a model the client's runtime can't run for an eval", async () => {
    await open({ targets: [{ harnessId: "codex" }], purpose: "eval" });
    expect(option(/gpt-5\.6 luna/i)).toHaveAttribute("aria-disabled", "true");
    expect(option(/gpt-5\.5/i)).not.toHaveAttribute("aria-disabled", "true");
  });

  it("locks nothing for an emulated client", async () => {
    await open({ targets: [null], purpose: "eval" });
    expect(option(/gpt-5\.6 luna/i)).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});
