import type { ConformanceReport } from "@mcpjam/sdk/browser";
import type { ConformanceAutofillPlan } from "./conformance-autofill.js";
import type { ProtocolVersionPin } from "./conformance-settings.js";

export const AUTOFILL_WARNING =
  "AI may choose the wrong tool or values. A check could fail or be unable to run even if your server works correctly. Some checks can call the same tool more than once and change real data.";

export interface ConformanceAutofillPreview extends ConformanceAutofillPlan {
  planId: string;
  expiresAt: number;
  status: "pending" | "approved" | "denied" | "claimed";
  projectId: string;
  serverId?: string;
  serverName: string;
  connectionId?: string;
  version: ProtocolVersionPin;
  warning: string;
}

export function markAutofilled(
  report: ConformanceReport,
  ids?: readonly string[] | ReadonlySet<string>,
): ConformanceReport {
  if (!ids) return report;
  const auto = new Set(ids);
  if (!auto.size) return report;
  return {
    ...report,
    groups: report.groups.map((group) => ({
      ...group,
      cases: group.cases.map((item) =>
        auto.has(item.id) ? { ...item, aiAutofilled: true } : item,
      ),
    })),
  };
}
