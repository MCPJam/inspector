/**
 * Mount-scoped registration of the app catalog or selected-context `ui_*` tools.
 *
 * Mounted once near the App root (beside the inspector command handlers, in
 * BOTH local and hosted modes). Registration feeds ONE destination: the UI
 * tools registry. Who reads the registry is not this hook's business — today
 * that is Ask MCPJam's snapshot/executor and the native publisher
 * (`use-publish-native-ui-tools.ts`), which mirrors the publishable entries
 * onto `document.modelContext`. Cleanup aborts everything, which removes the
 * tools from both.
 *
 * Pass `enabled: false` on surfaces whose end user is not the inspector
 * operator (the standalone scenario chat route): inspector-driving tools must
 * not exist on that page at all. Toggling `enabled` registers/unregisters
 * accordingly.
 * Selected-result surfaces supply a stable `tools` array and `scope: "surface"`;
 * cleanup also fences retained callbacks before a different selection mounts.
 */

import { useLayoutEffect } from "react";
import { buildUiToolsCatalog } from "./ui-tools-catalog";
import { useUiToolsRegistry, type UiToolDefinition } from "./ui-tools-registry";
import { errorResult } from "./groups/shared";

export function useRegisterUiTools(options?: {
  enabled?: boolean;
  /** A stable, context-specific list; omitted for the app-wide catalog. */
  tools?: readonly UiToolDefinition[];
  scope?: "global" | "surface";
}): void {
  const enabled = options?.enabled ?? true;
  const tools = options?.tools;
  const scope = options?.scope ?? "global";
  useLayoutEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const registerUiTool = useUiToolsRegistry.getState().registerUiTool;
    for (const def of tools ?? buildUiToolsCatalog()) {
      const scoped = tools
        ? {
            ...def,
            execute: (...args: Parameters<UiToolDefinition["execute"]>) =>
              controller.signal.aborted
                ? Promise.resolve(
                    errorResult("This action expired. Reopen its page."),
                  )
                : def.execute(...args),
          }
        : def;
      // The app-wide catalog gets priority in the snapshot's 64-entry cap;
      // context-specific registrations use surface scope instead.
      registerUiTool(scoped, { signal: controller.signal, scope });
    }
    return () => controller.abort();
  }, [enabled, tools, scope]);
}
