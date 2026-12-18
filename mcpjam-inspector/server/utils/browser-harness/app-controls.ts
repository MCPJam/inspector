import type { McpAppBrowserHarness } from "../mcp-app-browser-harness";

export interface PersonaAppControl {
  toolCallId: string;
  role: string;
  name: string;
  scope?: "host";
}

/** Fields a `type` action fills, listed only for an agent step. */
const FIELD_ROLES = ["textbox", "searchbox", "spinbutton"];

/** A persona's list holds at most 20 controls; the backend drops a longer one. */
const MAX_CONTROLS = 20;
/** The sidebar's and side panel's entries take at most this many of them. */
const MAX_ENTRY_CONTROLS = 8;

/**
 * The App entries of the run page's sidebar and side panel, as host controls
 * for the persona, a script or an agent step to open, with or without a
 * mounted App. `toolCallId` is the App or page a click on one is recorded on.
 */
export function entryControls(
  harness: Pick<McpAppBrowserHarness, "workspaceEntries">,
  toolCallId: string,
): PersonaAppControl[] {
  return harness.workspaceEntries().slice(0, MAX_ENTRY_CONTROLS)
    .map(({ role, name }) => ({ toolCallId, role, name, scope: "host" }));
}

/**
 * The mounted app's named controls, with its text fields when `fields` is
 * set, then the run page's App entries: at most 20 in all. A name that is
 * missing, too long or shared is left out, so each entry resolves to one
 * element. Only names are read, never a value.
 */
export async function readAppControls(
  harness: Pick<McpAppBrowserHarness, "visibleHostAppControl" | "captureSnapshot" | "workspaceEntries">,
  toolCallId: string,
  fields = false,
): Promise<PersonaAppControl[]> {
  const entries = entryControls(harness, toolCallId);
  const hostControl = await harness.visibleHostAppControl();
  if (hostControl === "Show app")
    return [{ toolCallId, role: "button", name: hostControl, scope: "host" }, ...entries];
  const { elements } = await harness.captureSnapshot(toolCallId);
  const controls: PersonaAppControl[] = elements
    .flatMap(({ role, ambiguous }) => {
      if (ambiguous || !role?.name || role.name.length > 200) return [];
      if (![
        "button", "link", "checkbox", "radio", "switch", "menuitem", "tab",
        ...(fields ? FIELD_ROLES : []),
      ].includes(role.role)) {
        return [];
      }
      return [{ toolCallId, role: role.role, name: role.name }];
    })
    .slice(0, MAX_CONTROLS - entries.length - (hostControl ? 1 : 0));
  if (hostControl) {
    controls.push({ toolCallId, role: "button", name: hostControl, scope: "host" });
  }
  return [...controls, ...entries];
}

/** At most this much of an app's text goes to an agent step's model. */
export const MAX_APP_TEXT_CHARS = 4_000;

/**
 * A field's line in an ARIA snapshot: role, name and attributes, then its value.
 * The key is a single-quoted string when the name has a `: `, a `#` or the like,
 * with `''` for an apostrophe inside it.
 */
const FIELD_LINE =
  /^(\s*- (?:(?:textbox|searchbox|spinbutton|combobox|slider)(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*|'(?:textbox|searchbox|spinbutton|combobox|slider)(?:[^']|'')*')):.*$/;

const FIELD_HEAD = /^\s*- '?(?:textbox|searchbox|spinbutton|combobox|slider)\b/;
const TEXT_LINE = /^\s*- text(?::|$)/;

/**
 * `tree` without any field's value. The snapshot prints a value after the
 * field's name, except for a field with a placeholder: its value is then a
 * `text` child on a line of its own, so the lines under a field lose their
 * `text` too. The placeholder and any other child stay.
 */
function withoutFieldValues(tree: string): string {
  const kept: string[] = [];
  let fieldIndent = -1;
  for (const line of tree.split("\n")) {
    const indent = line.length - line.trimStart().length;
    if (fieldIndent >= 0 && indent <= fieldIndent) fieldIndent = -1;
    if (fieldIndent >= 0 && TEXT_LINE.test(line)) continue;
    kept.push(line.replace(FIELD_LINE, "$1"));
    if (FIELD_HEAD.test(line)) fieldIndent = indent;
  }
  return kept.join("\n");
}

/**
 * The mounted app's text as its accessibility snapshot reads it, for an agent
 * step that has to read the screen, such as a price. A field's value is left
 * out, since the snapshot shows even a password's; past the limit the text is
 * cut, and says so. `scrub` runs before the cut, which could otherwise leave
 * part of a secret the app shows where no scrubber finds it.
 */
export async function readAppScreenText(
  harness: Pick<McpAppBrowserHarness, "captureSnapshot">,
  toolCallId: string,
  scrub: (text: string) => string = (text) => text,
): Promise<string> {
  const { tree } = await harness.captureSnapshot(toolCallId);
  const text = scrub(withoutFieldValues(tree)).trim();
  return text.length > MAX_APP_TEXT_CHARS ? `${text.slice(0, MAX_APP_TEXT_CHARS)}\n… [cut]` : text;
}
