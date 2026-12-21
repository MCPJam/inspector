import { isDeepStrictEqual } from "node:util";
import type { ScriptedStep } from "@/shared/scripted-steps";
import { parsePluginSettingsDocument, PluginSettingsError } from "../../../shared/plugin-settings";
import {
  deepLinkApp, type HarnessPresentation, type RunAppOpenIntent, type RunAppPartIntent,
} from "../../../shared/unattended-workspace";
import type { ScriptedStepResult } from "../mcp-app-browser-harness";
import type { PageHostIntent } from "./client-page-run";

/**
 * The run page's App entries as host controls: the sidebar's global entries
 * and the side panel's thread entries, and on the client page each App's
 * quick action, settings and @-mention search, and the controls the person
 * answers, such as a sign-in's. The persona, a script or an eval agent step
 * uses one with a `scope: "host"` click, with or without a mounted App,
 * through the intent a click on the control sends. The model under test
 * can't: its input stays inside its App (`model-input-gate.ts`).
 */
export interface WorkspaceEntry {
  role: "button" | "menuitem" | "option" | "switch";
  name: string;
  /** An App entry's open, an App part's intent, or a page control's, such as a sign-in's Not now. */
  intent: RunAppOpenIntent | RunAppPartIntent | PageHostIntent;
}

/** The App panel's own host controls; an entry with one of their names is left out. */
const APP_PANEL_CONTROLS = new Set(["Back to chat", "Show app"]);

type CatalogServer = NonNullable<HarnessPresentation["appCatalog"]>["servers"][number];

/**
 * An open settings' choices a click can make: each other option of a field
 * with options, and each switch. A click saves its choice, as picking it and
 * then "Save settings" would. Text and number fields need typing, which host
 * controls don't take.
 */
function settingsChoices({ serverId, settings }: CatalogServer): WorkspaceEntry[] {
  if (settings?.document === undefined) return [];
  let document: ReturnType<typeof parsePluginSettingsDocument>;
  try {
    document = parsePluginSettingsDocument(settings.document);
  } catch (error) {
    // The page shows why settings it can't read won't load; they offer no choice.
    if (error instanceof PluginSettingsError) return [];
    throw error;
  }
  return document.fields.flatMap(({ name, title, type, enum: options }): WorkspaceEntry[] => {
    const value = document.values[name];
    const save = (set: string | boolean) => ({ kind: "settings" as const, serverId, set: { [name]: set } });
    if (type === "boolean") return [{ role: "switch", name: title, intent: save(value !== true) }];
    return (options ?? []).filter((option) => option !== value)
      .map((option) => ({ role: "option", name: `${title}: ${option}`, intent: save(option) }));
  });
}

/** A link in a reply, written in markdown or bare, as the conversation shows it. */
const REPLY_LINK =
  /\[((?:\\.|[^[\]\\])*)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)|((?:codex|chatgpt):\/\/plugins\/[^\s)\]>]+|https:\/\/chatgpt\.com\/plugins\/[^\s)\]>]+)/g;

/** The plugin links in the run's replies, which the conversation shows as buttons that open their App. */
function deepLinks({ messages = [], appCatalog }: HarnessPresentation): WorkspaceEntry[] {
  return messages.flatMap((message) => message.role !== "assistant" ? [] :
    [...message.text.matchAll(REPLY_LINK)].flatMap(([link, label, href, url = href ?? link]): WorkspaceEntry[] => {
      const intent = deepLinkApp(appCatalog, url);
      return intent ? [{ role: "button", name: label ?? url, intent }] : [];
    }));
}

/**
 * Each control the page offers, by the role and name the sidebar (a button)
 * or the side panel's menu (a menu item) shows it with. On the client page,
 * its own `controls` come first, such as a sign-in's Connect and Not now,
 * and each App's parts follow: an App row's quick action (a button) and its
 * "Settings" (a menu item), an open settings' choices, and a server in the
 * composer's @-mention list (an option). A name two controls share is left
 * out, so a control always resolves to one intent.
 */
export function listWorkspaceEntries(
  presentation: HarnessPresentation | undefined,
  clientPage?: { controls: readonly WorkspaceEntry[] },
): WorkspaceEntry[] {
  const parts = clientPage !== undefined;
  const entries: WorkspaceEntry[] = [...(clientPage?.controls ?? [])];
  for (const server of presentation?.appCatalog?.servers ?? []) {
    const { serverId, name: serverName, entries: declared } = server;
    for (const { kind, toolName, title, unopenable } of declared) {
      if (kind === "quick-action" && parts) {
        entries.push({ role: "button", name: title, intent: { kind, serverId, toolName } });
      }
      if ((kind !== "global" && kind !== "thread") || unopenable || APP_PANEL_CONTROLS.has(title)) continue;
      entries.push({
        role: kind === "global" ? "button" : "menuitem",
        name: title,
        intent: { kind: "open-app", serverId, toolName, entrypoint: kind },
      });
    }
    if (!parts) continue;
    if (server.settings) {
      entries.push({ role: "menuitem", name: "Settings", intent: { kind: "settings", serverId } }, ...settingsChoices(server));
    }
    // Searching with nothing typed lists what the server suggests first.
    if (server.mentions) entries.push({ role: "option", name: serverName, intent: { kind: "mention", serverId, query: "" } });
  }
  if (parts && presentation) entries.push(...deepLinks(presentation));
  const named = (entry: WorkspaceEntry) => entries.filter(({ role, name }) => role === entry.role && name === entry.name);
  // A control listed twice, such as a reply's link to a sidebar App, is listed once.
  return entries.filter((entry, index) =>
    named(entry).every(({ intent }) => isDeepStrictEqual(intent, entry.intent)) && named(entry)[0] === entries[index]);
}

/** The role and name a host click names exactly, as a persona's click records them. */
function exactHostTarget(step: ScriptedStep) {
  if (step.kind !== "click" || step.target.scope !== "host" || (step.clickType ?? "left") !== "left") return undefined;
  const { role, css, text, testId, nth } = step.target;
  return role?.exact && !css && !text && !testId && nth === undefined ? role : undefined;
}

/** The entry a host click names, by the exact role and name a persona's click records. */
export function workspaceEntryFor(entries: readonly WorkspaceEntry[], step: ScriptedStep): WorkspaceEntry | undefined {
  const role = exactHostTarget(step);
  return role && entries.find((entry) => entry.role === role.role && entry.name === role.name);
}

/**
 * The App panel control of today's run page that a host click names.
 * Recordings made on that page keep their host targets on the client page,
 * which draws neither control (KES-1060's rule: an earlier recording replays
 * on every run page, its Show app and Back to chat keeping their meaning).
 * There, Show app shows the step's App, as the panel's button did, and Back to
 * chat has no panel to hide, so it succeeds as it is. Every other host target
 * resolves by the same role and name on both pages (`listWorkspaceEntries`).
 */
export function recordedAppPanelControl(step: ScriptedStep): string | undefined {
  const role = exactHostTarget(step);
  return role?.role === "button" && role.name !== undefined && APP_PANEL_CONTROLS.has(role.name) ? role.name : undefined;
}

/**
 * Uses `entry` as one scripted step. It resolves once the intent ran or
 * failed to, so the next step sees its outcome; a failure is the step's reason.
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
