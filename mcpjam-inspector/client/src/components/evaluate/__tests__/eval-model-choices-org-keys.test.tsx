import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EvalModelChoices } from "../eval-model-choices";
import { replaceRunModelSelection } from "../suite-run-inherited-model";
import { modelTargetKey } from "@/lib/model-target";
import type { ModelDefinition } from "@/shared/types";
import { withSavedSelectionLocks } from "@/components/chat-v2/shared/available-models";

vi.mock("@/hooks/use-host-harness-targets", () => ({
  useHostHarnessTargets: () => ({}),
  useHostHarnessLoader: () => async () => null,
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (select: (state: { themeMode: "light" }) => unknown) =>
    select({ themeMode: "light" }),
}));

// While the organization requires its own keys the list holds only its models.
const ORG_MODELS = [
  {
    id: "claude-sonnet-4-5",
    name: "Claude Sonnet 4.5",
    provider: "anthropic",
    hosted: false,
    orgProvider: { providerKey: "anthropic", id: "conn_1" },
  },
] as ModelDefinition[];

describe("EvalModelChoices — organization requires its own keys", () => {
  it("labels an automatically substituted client model for this run", () => {
    render(
      <EvalModelChoices
        harnessTargets={[]}
        value={{ includeClientDefaults: true, explicitTargets: [] }}
        inheritedModel={ORG_MODELS[0]}
        inheritedOverride
        defaultModelId="anthropic/claude-haiku-4.5"
        onChange={vi.fn()}
        disabled={false}
        testId="choices"
        availableModels={ORG_MODELS}
        requireOrgKeys
      />,
    );
    expect(screen.getByRole("button", { name: /Claude Sonnet 4.5.*For this run.*Claude Haiku 4.5/ })).toBeVisible();
  });

  it("names the saved hosted target while prompting for a replacement", async () => {
    render(
      <EvalModelChoices
        harnessTargets={[]}
        value={{
          includeClientDefaults: false,
          explicitTargets: [{ modelId: "anthropic/claude-haiku-4.5" }],
        }}
        onChange={vi.fn()}
        disabled={false}
        testId="choices"
        availableModels={ORG_MODELS}
        requireOrgKeys
      />,
    );

    const warning = screen.getByTestId("model-trigger-org-keys-warning");
    expect(warning).toHaveTextContent(
      "Choose an organization model",
    );
    expect(screen.getByRole("button", { name: /Choose an organization model.*Claude Haiku 4.5/ })).toBeVisible();

    await userEvent
      .setup()
      .click(within(screen.getByTestId("choices")).getAllByRole("button")[0]!);
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("Claude Sonnet 4.5");
    expect(screen.queryByText("Free models")).not.toBeInTheDocument();
  });

  it("keeps each disallowed target's effort beside its warning", () => {
    // Two saved targets of one model differ only by effort; without it both
    // triggers would read the same.
    const hosted = {
      modelId: "anthropic/claude-haiku-4.5",
      source: "hosted" as const,
      fallback: { provider: "none" as const, model: "none" as const },
    };
    render(
      <EvalModelChoices
        harnessTargets={[]}
        value={{
          includeClientDefaults: false,
          explicitTargets: [
            {
              modelId: "anthropic/claude-haiku-4.5",
              selection: { ...hosted, settings: { reasoningEffort: "low" } },
            },
            {
              modelId: "anthropic/claude-haiku-4.5",
              selection: { ...hosted, settings: { reasoningEffort: "high" } },
            },
          ],
        }}
        onChange={vi.fn()}
        disabled={false}
        testId="choices"
        availableModels={ORG_MODELS}
        requireOrgKeys
      />,
    );
    expect(
      screen.getAllByTestId("model-trigger-org-keys-warning"),
    ).toHaveLength(2);
    const choices = within(screen.getByTestId("choices"));
    expect(choices.getByText("Low")).toBeInTheDocument();
    expect(choices.getByText("High")).toBeInTheDocument();
    expect(choices.getByRole("button", { name: /Remove unavailable model Claude Haiku 4.5, Low/ })).toBeVisible();
    expect(choices.getByRole("button", { name: /Remove unavailable model Claude Haiku 4.5, High/ })).toBeVisible();
  });

  it("warns about a saved hosted target that an org connection also lists, by source and connection", () => {
    // The org's OpenRouter connection lists the hosted catalog's id. Only the
    // target saved on that connection is allowed; the hosted one still warns.
    const fallback = { provider: "none" as const, model: "none" as const };
    const modelId = "anthropic/claude-haiku-4.5";
    const openRouterRow = {
      id: modelId,
      name: "Claude Haiku 4.5",
      provider: "openrouter",
      hosted: false,
      orgProvider: { providerKey: "openrouter", id: "conn_or" },
    } as ModelDefinition;
    render(
      <EvalModelChoices
        harnessTargets={[]}
        value={{
          includeClientDefaults: false,
          explicitTargets: [
            { modelId, selection: { modelId, source: "hosted", fallback } },
            {
              modelId,
              selection: {
                modelId,
                source: "org",
                connectionRef: { kind: "orgProvider", id: "conn_or" },
                fallback,
              },
            },
          ],
        }}
        onChange={vi.fn()}
        disabled={false}
        testId="choices"
        availableModels={[...ORG_MODELS, openRouterRow]}
        requireOrgKeys
      />,
    );
    expect(
      screen.getAllByTestId("model-trigger-org-keys-warning"),
    ).toHaveLength(1);
  });

  it("keeps the raw id, without a warning, when the policy is off", () => {
    render(
      <EvalModelChoices
        harnessTargets={[]}
        value={{
          includeClientDefaults: false,
          explicitTargets: [{ modelId: "acme/retired" }],
        }}
        onChange={vi.fn()}
        disabled={false}
        testId="choices"
        availableModels={ORG_MODELS}
      />,
    );
    expect(
      screen.queryByTestId("model-trigger-org-keys-warning"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("choices")).toHaveTextContent("acme/retired");
  });

  // The org Anthropic row's id is bare. Saved as that bare id, it would run as
  // a legacy id, which the policy refuses.
  const orgSonnet = {
    modelId: "anthropic/claude-sonnet-4.5",
    selection: {
      modelId: "anthropic/claude-sonnet-4.5",
      source: "org" as const,
      connectionRef: { kind: "orgProvider" as const, id: "conn_1" },
      nativeModelId: "claude-sonnet-4-5",
      fallback: { provider: "none" as const, model: "none" as const },
    },
  };

  it.each([
    [
      "a removed connection",
      {
        ...orgSonnet,
        selection: {
          ...orgSonnet.selection,
          connectionRef: { kind: "orgProvider" as const, id: "conn_removed" },
        },
      },
    ],
    ["a legacy id without a connection", { modelId: "claude-sonnet-4-5" }],
  ])(
    "warns about %s even when another connection lists the same model",
    (_label, target) => {
      render(
        <EvalModelChoices
          harnessTargets={[]}
          value={{ includeClientDefaults: false, explicitTargets: [target] }}
          onChange={vi.fn()}
          disabled={false}
          testId="choices"
          availableModels={ORG_MODELS}
          requireOrgKeys
        />,
      );
      expect(
        screen.getByTestId("model-trigger-org-keys-warning"),
      ).toBeInTheDocument();
    },
  );

  it("saves a bare-id org row picked in place of a target with its org selection", async () => {
    const onChange = vi.fn();
    render(
      <EvalModelChoices
        harnessTargets={[]}
        value={{
          includeClientDefaults: false,
          explicitTargets: [{ modelId: "anthropic/claude-haiku-4.5" }],
        }}
        onChange={onChange}
        disabled={false}
        testId="choices"
        availableModels={ORG_MODELS}
        requireOrgKeys
      />,
    );
    const user = userEvent.setup();
    await user.click(
      within(screen.getByTestId("choices")).getAllByRole("button")[0]!,
    );
    await user.click(
      screen.getByRole("option", { name: /Claude Sonnet 4\.5/ }),
    );
    expect(onChange.mock.lastCall?.[0]).toEqual({
      includeClientDefaults: false,
      explicitTargets: [orgSonnet],
    });
  });

  it.each(["claude-sonnet-4-5", orgSonnet.modelId])(
    "tracks the model chosen for Client default when %s is already a target",
    async (id) => {
      const row = { ...ORG_MODELS[0], id, nativeModelId: "claude-sonnet-4-5" };
      const value = { includeClientDefaults: true, explicitTargets: [orgSonnet] };
      const onChange = vi.fn();
      render(
        <EvalModelChoices
          harnessTargets={[]}
          inheritedModel={null}
          value={value}
          onChange={(next, edit) =>
            onChange(replaceRunModelSelection(value, next, edit))
          }
          disabled={false}
          testId="choices"
          availableModels={[row]}
          requireOrgKeys
        />,
      );
      const user = userEvent.setup();
      await user.click(
        screen.getByRole("button", { name: "Choose an organization model" }),
      );
      await user.click(screen.getByRole("option", { name: /Claude Sonnet 4\.5/ }));
      expect(onChange).toHaveBeenLastCalledWith({
        includeClientDefaults: false,
        explicitTargets: [orgSonnet],
        inheritedReplacementKey: modelTargetKey(orgSonnet),
      });
    },
  );

  it("saves a bare-id org row from Add model with its org selection", async () => {
    const onChange = vi.fn();
    render(
      <EvalModelChoices
        harnessTargets={[]}
        value={{ includeClientDefaults: false, explicitTargets: [] }}
        onChange={onChange}
        disabled={false}
        testId="choices"
        availableModels={ORG_MODELS}
        requireOrgKeys
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Add model/ }));
    await user.click(
      screen.getByRole("option", { name: /Claude Sonnet 4\.5/ }),
    );
    expect(onChange).toHaveBeenLastCalledWith({
      includeClientDefaults: false,
      explicitTargets: [orgSonnet],
    });
  });

  it("reads that saved target back as the org row, without a warning", () => {
    render(
      <EvalModelChoices
        harnessTargets={[]}
        value={{ includeClientDefaults: false, explicitTargets: [orgSonnet] }}
        onChange={vi.fn()}
        disabled={false}
        testId="choices"
        availableModels={ORG_MODELS}
        requireOrgKeys
      />,
    );
    expect(
      screen.queryByTestId("model-trigger-org-keys-warning"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("choices")).toHaveTextContent(
      "Claude Sonnet 4.5",
    );
  });

  it("keeps the bare id of a picked org row when the policy is off", async () => {
    const onChange = vi.fn();
    render(
      <EvalModelChoices
        harnessTargets={[]}
        value={{ includeClientDefaults: false, explicitTargets: [] }}
        onChange={onChange}
        disabled={false}
        testId="choices"
        availableModels={ORG_MODELS}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Add model/ }));
    await user.click(
      screen.getByRole("option", { name: /Claude Sonnet 4\.5/ }),
    );
    expect(onChange).toHaveBeenLastCalledWith({
      includeClientDefaults: false,
      explicitTargets: [{ modelId: "claude-sonnet-4-5" }],
    });
  });

  describe("a target saved as a bare id before the fix", () => {
    const GPT51 = {
      id: "gpt-5.1",
      name: "GPT-5.1",
      provider: "openai",
      hosted: false,
      orgProvider: { providerKey: "openai", id: "conn_1" },
    } as ModelDefinition;
    // The list as `composeAvailableModels` builds it: the org row plus the
    // saved bare id kept as a disallowed row with the same id.
    const models = withSavedSelectionLocks([GPT51], ["gpt-5.1"], () => [GPT51]);
    const renderBadSave = () => {
      const onChange = vi.fn();
      render(
        <EvalModelChoices
          harnessTargets={[]}
          value={{
            includeClientDefaults: false,
            explicitTargets: [{ modelId: "gpt-5.1" }],
          }}
          onChange={onChange}
          disabled={false}
          testId="choices"
          availableModels={models}
          requireOrgKeys
        />,
      );
      return onChange;
    };

    it("is repaired by picking GPT-5.1 again on its chip", async () => {
      const onChange = renderBadSave();
      expect(
        screen.getByTestId("model-trigger-org-keys-warning"),
      ).toBeInTheDocument();
      const user = userEvent.setup();
      await user.click(
        within(screen.getByTestId("choices")).getAllByRole("button")[0]!,
      );
      await user.click(screen.getByRole("option", { name: /GPT-5\.1/ }));
      expect(onChange.mock.lastCall?.[0]).toEqual({
        includeClientDefaults: false,
        explicitTargets: [
          {
            modelId: "openai/gpt-5.1",
            selection: expect.objectContaining({
              source: "org",
              connectionRef: { kind: "orgProvider", id: "conn_1" },
              nativeModelId: "gpt-5.1",
            }),
          },
        ],
      });
    });

    it("still offers GPT-5.1 under Add model", async () => {
      renderBadSave();
      await userEvent
        .setup()
        .click(screen.getByRole("button", { name: /Add model/ }));
      expect(
        screen.getByRole("option", { name: /GPT-5\.1/ }),
      ).toBeInTheDocument();
    });
  });
});
