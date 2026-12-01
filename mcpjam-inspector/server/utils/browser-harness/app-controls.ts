import type { McpAppBrowserHarness } from "../mcp-app-browser-harness";

export interface PersonaAppControl {
  toolCallId: string;
  role: string;
  name: string;
  scope?: "host";
}

/**
 * The mounted app's named controls (at most 20). A name that is missing, too
 * long or shared is left out, so each entry resolves to one element. Only
 * names are read, never a value.
 */
export async function readAppControls(
  harness: Pick<McpAppBrowserHarness, "visibleHostAppControl" | "captureSnapshot">,
  toolCallId: string,
): Promise<PersonaAppControl[]> {
  const hostControl = await harness.visibleHostAppControl();
  if (hostControl === "Show app")
    return [{ toolCallId, role: "button", name: hostControl, scope: "host" }];
  const { elements } = await harness.captureSnapshot(toolCallId);
  const controls: PersonaAppControl[] = elements
    .flatMap(({ role, ambiguous }) => {
      if (ambiguous || !role?.name || role.name.length > 200) return [];
      if (!["button", "link", "checkbox", "radio", "switch", "menuitem", "tab"].includes(role.role)) {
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
