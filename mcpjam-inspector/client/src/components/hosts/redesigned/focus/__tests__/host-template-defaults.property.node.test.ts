import { describe, expect, it } from "vitest";
import {
  bundledHostCompatCatalog,
  getCatalogTemplate,
} from "@mcpjam/sdk/host-compat";
import { canonicalizeHostConfigV2 } from "@mcpjam/sdk/host-config/internal";
import { checkProperty } from "@mcpjam/testing/property";
import { stableStringifyJson } from "@/lib/client-config";
import {
  cloneHostTemplateInput,
  hostConfigDtoToInput,
  type HostConfigInputV2,
} from "@/lib/client-config-v2";
import { applyHostTemplate, savesAsSameClient } from "../host-template-defaults";

const catalog = bundledHostCompatCatalog();
const templates = Object.keys(catalog.hostsById).flatMap((hostStyle) => {
  const template = getCatalogTemplate(catalog, hostStyle);
  return template ? [{ hostStyle, template }] : [];
});

/** What the user brought to the client. */
const USER_EDITS: Partial<HostConfigInputV2>[] = [
  { modelId: "openai/gpt-qa" },
  { systemPrompt: "Answer in one line." },
  { temperature: 0.123 },
  { serverIds: ["server-b", "server-a"] },
  { optionalServerIds: ["server-a"] },
  { computer: { kind: "personal", workdir: "/workspace/qa" } },
];

/** How the client behaves. No catalog entry has any of these values. */
const BEHAVIOUR_EDITS: ((
  draft: HostConfigInputV2,
) => Partial<HostConfigInputV2>)[] = [
  (draft) => ({ respectToolVisibility: !draft.respectToolVisibility }),
  (draft) => ({ clientCapabilities: { ...draft.clientCapabilities, qa: {} } }),
  (draft) => ({
    connectionDefaults: { ...draft.connectionDefaults, requestTimeout: 4321 },
  }),
  (draft) => ({
    mcpProfile: {
      ...draft.mcpProfile,
      profileVersion: 1,
      modelResources: {
        list: !draft.mcpProfile?.modelResources?.list,
        templates: !draft.mcpProfile?.modelResources?.templates,
        read: !draft.mcpProfile?.modelResources?.read,
        omitUiFromLists: !draft.mcpProfile?.modelResources?.omitUiFromLists,
      },
    },
  }),
];

/** What the backend stores, model selection aside. */
function stored(draft: HostConfigInputV2) {
  return canonicalizeHostConfigV2({
    ...draft,
    modelSelection: undefined,
    chatUiOverride: draft.chatUiOverride && { ...draft.chatUiOverride },
  });
}

function saveAndReload(draft: HostConfigInputV2): HostConfigInputV2 {
  return hostConfigDtoToInput({
    ...cloneHostTemplateInput(stored(draft)),
    id: "saved-config",
    schemaVersion: 2,
  });
}

describe("applyHostTemplate", () => {
  it("resets behaviour, keeps what the user brought, and then has nothing left to do", async () => {
    const report = await checkProperty(
      (draw) => {
        const { hostStyle, template } = draw.pick(templates);
        draw.note(hostStyle);
        const latest = cloneHostTemplateInput(template);

        const userEdits = Object.assign(
          {},
          ...USER_EDITS.filter(() => draw.choice(1) === 1),
        ) as Partial<HostConfigInputV2>;
        const header = draw.choice(1) === 1;
        const mine: HostConfigInputV2 = {
          ...latest,
          ...userEdits,
          connectionDefaults: {
            ...latest.connectionDefaults,
            headers: {
              ...latest.connectionDefaults.headers,
              ...(header ? { "X-QA": "1" } : {}),
            },
          },
        };
        const behaviourEdits = BEHAVIOUR_EDITS.filter(
          () => draw.choice(1) === 1,
        );
        const edited = behaviourEdits.reduce(
          (draft, edit) => ({ ...draft, ...edit(draft) }),
          mine,
        );
        if (Object.keys(userEdits).length > 0 || header) draw.saw("user edit");
        if (behaviourEdits.length > 0) draw.saw("behaviour edit");
        else draw.saw("behaviour untouched");

        const saved = saveAndReload(edited);
        if (draw.choice(1) === 1) {
          draw.saw("legacy model");
          saved.modelSelection = { source: "legacy", modelId: saved.modelId };
        }
        const updated = applyHostTemplate(template, saved);

        // `mine` is the catalog entry with only the user's own edits on it.
        if (
          stableStringifyJson(stored(updated)) !==
          stableStringifyJson(stored(mine))
        )
          return "the update is not the catalog entry plus the user's edits";
        if (updated.modelSelection?.source !== saved.modelSelection?.source)
          return "the update changed the model selection";

        if (savesAsSameClient(saved, updated) !== (behaviourEdits.length === 0))
          return "the button does not show whether there is something to update";

        const reloaded = {
          ...saveAndReload(updated),
          modelSelection: updated.modelSelection,
        };
        if (!savesAsSameClient(reloaded, applyHostTemplate(template, reloaded)))
          return "the button stays active after its own update";
      },
      { runs: 600, seed: 42 },
    );
    expect(report.saw["user edit"]).toBeGreaterThan(0);
    expect(report.saw["behaviour edit"]).toBeGreaterThan(0);
    expect(report.saw["behaviour untouched"]).toBeGreaterThan(0);
    expect(report.saw["legacy model"]).toBeGreaterThan(0);
  });
});
