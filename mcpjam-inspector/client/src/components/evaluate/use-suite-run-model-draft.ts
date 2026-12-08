import { useState } from "react";
import {
  isModelSelection,
  type ModelSelection as SavedModel,
} from "@mcpjam/sdk/browser";
import { z } from "zod";
import { emptyModelSelection, type ModelSelection } from "@/components/environment-composer/environment-stack";

const draftSchema = z.object({
  hostIds: z.array(z.string()).optional(),
  models: z.record(z.string(), z.object({
    includeClientDefaults: z.boolean(),
    explicitTargets: z.array(z.object({
      modelId: z.string(),
      selection: z.custom<SavedModel>(isModelSelection).optional(),
    })),
  })),
});

export function useSuiteRunModelDraft(key: string | null, defaults: Record<string, ModelSelection>) {
  const [draft, setDraft] = useState<z.infer<typeof draftSchema> | null>(() => {
    if (!key) return null;
    try {
      const raw = sessionStorage.getItem(key);
      const parsed = draftSchema.safeParse(raw === null ? null : JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      console.debug("Evaluate run draft could not be restored");
      return null;
    }
  });
  const defaultHosts = Object.keys(defaults);
  const selections = draft ? Object.fromEntries(
    (draft.hostIds ?? defaultHosts).map((id) => [id, draft.models[id] ?? defaults[id] ?? emptyModelSelection()]),
  ) : defaults;
  const updateDraft = (picks: typeof selections | null) => {
    const hostIds = picks ? Object.keys(picks) : [];
    // Untouched rows still refer to the current defaults. Rebuild them after settings changes.
    const next = picks && {
      hostIds: hostIds.length === defaultHosts.length && hostIds.every((id, i) => id === defaultHosts[i]) ? undefined : hostIds,
      models: Object.fromEntries(Object.entries(picks).filter(([id, model]) => model !== defaults[id])),
    };
    setDraft(next);
    if (!key) return;
    try {
      if (next) sessionStorage.setItem(key, JSON.stringify(next));
      else sessionStorage.removeItem(key);
    } catch {
      console.debug("Evaluate run picks could only be kept in memory");
    }
  };
  return [selections, updateDraft] as const;
}
