import type { McpAppBrowserHarness } from "../mcp-app-browser-harness";

export interface PersonaAppControl {
  toolCallId: string;
  role: string;
  name: string;
  scope?: "host";
}

/** Fields a `type` action fills, listed only for an agent step. */
const FIELD_ROLES = ["textbox", "searchbox", "spinbutton"];

/**
 * The mounted app's named controls (at most 20), with its text fields when
 * `fields` is set. A name that is missing, too long or shared is left out, so
 * each entry resolves to one element. Only names are read, never a value.
 */
export async function readAppControls(
  harness: Pick<McpAppBrowserHarness, "visibleHostAppControl" | "captureSnapshot">,
  toolCallId: string,
  fields = false,
): Promise<PersonaAppControl[]> {
  const hostControl = await harness.visibleHostAppControl();
  if (hostControl === "Show app")
    return [{ toolCallId, role: "button", name: hostControl, scope: "host" }];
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
    .slice(0, hostControl ? 19 : 20);
  if (hostControl) {
    controls.push({ toolCallId, role: "button", name: hostControl, scope: "host" });
  }
  return controls;
}

/** At most this much of an app's text goes to an agent step's model. */
export const MAX_APP_TEXT_CHARS = 4_000;

/** A field's line in an ARIA snapshot: role, name and attributes, then its value. */
const FIELD_LINE =
  /^(\s*- (?:textbox|searchbox|spinbutton|combobox|slider)(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*):.*$/;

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
  const text = scrub(tree
    .split("\n")
    .map((line) => line.replace(FIELD_LINE, "$1"))
    .join("\n"))
    .trim();
  return text.length > MAX_APP_TEXT_CHARS ? `${text.slice(0, MAX_APP_TEXT_CHARS)}\n… [cut]` : text;
}
