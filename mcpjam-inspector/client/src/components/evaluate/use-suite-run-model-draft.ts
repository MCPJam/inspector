import { useState } from "react";
import {
  isModelSelection,
  type ModelSelection as SavedModel,
} from "@mcpjam/sdk/browser";
import { z } from "zod";
import type { ModelSelection } from "@/components/environment-composer/environment-stack";

type Draft = { hostIds?: string[]; models?: Record<string, ModelSelection> };

const draftSchema = z.object({
  hostIds: z.array(z.string()).optional(),
  models: z.record(z.string(), z.object({
    includeClientDefaults: z.boolean(),
    explicitTargets: z.array(z.object({
      modelId: z.string(),
      selection: z.custom<SavedModel>(isModelSelection).optional(),
    })),
  })).optional(),
});

// The picker is a one-run override. Keep it in this tab when the person
// leaves to configure a prerequisite or a server redirects for sign-in.
export function useSuiteRunModelDraft(key: string | null) {
  const [draft, setDraft] = useState<Draft | null>(() => {
    if (!key) return null;
    try {
      const parsed = draftSchema.safeParse(
        JSON.parse(sessionStorage.getItem(key) ?? "null"),
      );
      return parsed.success ? parsed.data : null;
    } catch {
      // Unavailable storage or an unreadable draft: use the suite's defaults.
      return null;
    }
  });
  const updateDraft = (next: Draft | null) => {
    setDraft(next);
    if (!key) return;
    try {
      if (next) sessionStorage.setItem(key, JSON.stringify(next));
      else sessionStorage.removeItem(key);
    } catch {
      console.debug("Evaluate run picks could only be kept in memory");
    }
  };
  return [draft, updateDraft] as const;
}
