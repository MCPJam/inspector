import { createContext, useContext } from "react";
import type { ConformanceAutofillPreview } from "@/shared/conformance-autofill-preview";

/** Run-scoped metadata only. Probes never belong in project defaults. */
export type AutofilledRun = {
  planId: string;
  connectionId?: string;
  checkIds: ReadonlySet<string>;
};

export function approvedRun(plan: ConformanceAutofillPreview): AutofilledRun {
  return {
    planId: plan.planId,
    connectionId: plan.connectionId,
    checkIds: new Set(
      plan.checks
        .filter((check) => check.source === "ai")
        .map((check) => check.checkId),
    ),
  };
}

export const AutofilledRunContext = createContext<AutofilledRun | undefined>(
  undefined,
);

export function useAutofilledRun() {
  return useContext(AutofilledRunContext);
}
