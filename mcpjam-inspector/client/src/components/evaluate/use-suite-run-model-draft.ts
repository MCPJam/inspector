import { useState } from "react";
import {
  isModelSelection,
  type ModelSelection as SavedModel,
} from "@mcpjam/sdk/browser";
import { z } from "zod";
import type { ModelSelection } from "@/components/environment-composer/environment-stack";
import type { RunModelSelection } from "./suite-run-inherited-model";

const draftSchema = z.record(
  z.string(),
  z.object({
    includeClientDefaults: z.boolean(),
    inheritedReplacementKey: z.string().optional(),
    explicitTargets: z.array(z.object({
      modelId: z.string(),
      selection: z.custom<SavedModel>(isModelSelection).optional(),
    })),
  }).nullable(),
);

export function useSuiteRunModelDraft(
  key: string | null,
  defaults: Record<string, ModelSelection>,
  availableHostIds?: ReadonlySet<string>,
) {
  const [draft, setDraft] = useState<z.infer<typeof draftSchema> | null>(() => {
    if (!key) return null;
    try {
      const parsed = draftSchema.safeParse(JSON.parse(sessionStorage.getItem(key) ?? "null"));
      return parsed.success ? parsed.data : null;
    } catch {
      console.debug("Evaluate run draft could not be restored");
      return null;
    }
  });
  const selections: Record<string, RunModelSelection> = { ...defaults };
  for (const [id, model] of Object.entries(draft ?? {})) {
    if (availableHostIds && !availableHostIds.has(id)) continue;
    if (model === null) delete selections[id];
    else selections[id] = model;
  }
  const updateDraft = (picks: typeof selections | null) => {
    // Record only run-specific picks and removals, so untouched rows follow the suite.
    const next = picks && Object.fromEntries(
      Object.keys({ ...defaults, ...draft, ...picks })
        .filter((id) => !availableHostIds || availableHostIds.has(id))
        .filter((id) => picks[id] !== defaults[id] || (!picks[id] && draft?.[id] === null))
        .map((id) => [id, picks[id] ?? null]),
    );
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
