import type { ScriptedStep } from "@/shared/scripted-steps";
import type { HarnessPresentation, RunAppOpenIntent } from "../../../shared/unattended-workspace";
import type { ScriptedStepResult } from "../mcp-app-browser-harness";
import type { PageHostIntent } from "./client-page-run";

/**
 * The run page's App entries as host controls: the sidebar's global entries
 * and the side panel's thread entries, and on the client page its controls
 * the person answers, such as a sign-in's. The persona, a script or an eval
 * agent step uses one with a `scope: "host"` click, with or without a mounted
 * App, through the intent a click on it sends. The model under test can't:
 * its input stays inside its App (`model-input-gate.ts`).
 */
export interface WorkspaceEntry {
  role: "button" | "menuitem";
  name: string;
  /** An App entry's open, or a page control's intent, such as a sign-in's Not now. */
  intent: RunAppOpenIntent | PageHostIntent;
}

/** The App panel's own host controls; an entry with one of their names is left out. */
const APP_PANEL_CONTROLS = new Set(["Back to chat", "Show app"]);

/**
 * Each entry the page can open, by the role and name the sidebar (a button)
 * or the side panel's menu (a menu item) shows it with, after the page's own
 * `controls`. A name two entries share is left out, so a control always
 * resolves to one entry.
 */
export function listWorkspaceEntries(
  presentation: HarnessPresentation | undefined,
  controls: readonly WorkspaceEntry[] = [],
): WorkspaceEntry[] {
  const entries: WorkspaceEntry[] = [...controls];
  for (const { serverId, entries: declared } of presentation?.appCatalog?.servers ?? []) {
    for (const { kind, toolName, title, unopenable } of declared) {
      if ((kind !== "global" && kind !== "thread") || unopenable || APP_PANEL_CONTROLS.has(title)) continue;
      entries.push({
        role: kind === "global" ? "button" : "menuitem",
        name: title,
        intent: { kind: "open-app", serverId, toolName, entrypoint: kind },
      });
    }
  }
  return entries.filter((entry) =>
    entries.filter(({ role, name }) => role === entry.role && name === entry.name).length === 1);
}

/** The entry a host click names, by the exact role and name a persona's click records. */
export function workspaceEntryFor(entries: readonly WorkspaceEntry[], step: ScriptedStep): WorkspaceEntry | undefined {
  if (step.kind !== "click" || step.target.scope !== "host" || (step.clickType ?? "left") !== "left") return undefined;
  const { role, css, text, testId, nth } = step.target;
  if (!role?.exact || css || text || testId || nth !== undefined) return undefined;
  return entries.find((entry) => entry.role === role.role && entry.name === role.name);
}

/**
 * Opens `entry` as one scripted step. It resolves once the App opened or
 * failed to, so the next step sees it; a failure is the step's reason.
 */
export async function openWorkspaceEntry(step: ScriptedStep, entry: WorkspaceEntry, io: {
  /** Read twice: the App's own render can take the last screenshot. */
  screenshotsLeft: () => boolean;
  open: (intent: WorkspaceEntry["intent"]) => Promise<void>;
  screenshot: () => Promise<string | undefined>;
}): Promise<ScriptedStepResult> {
  const started = Date.now();
  const empty = { step, widgetToolCalls: [], followUps: [] };
  if (!io.screenshotsLeft()) {
    return {
      ...empty, ok: false, reason: "per-iteration screenshot budget exhausted",
      elapsedMs: 0, note: "screenshot_budget_exceeded",
    };
  }
  let reason: string | undefined;
  try {
    await io.open(entry.intent);
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }
  return {
    ...empty, ok: !reason, ...(reason ? { reason } : {}),
    // An open whose render took the last screenshot still succeeded.
    screenshotBase64: io.screenshotsLeft() ? await io.screenshot() : undefined,
    elapsedMs: Date.now() - started,
  };
}
