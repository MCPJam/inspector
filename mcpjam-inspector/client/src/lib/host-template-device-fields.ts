import {
  seedFromHostTemplate,
  HOST_TEMPLATE_IDS,
  type HostTemplateId,
} from "@mcpjam/sdk/host-config/templates";
import { extractHostSafeAreaInsets } from "@/lib/client-config";
import type { PreferencesState } from "@/stores/preferences/preferences-store";

/** The selected host's template `hostContext`, or undefined without one. */
function hostTemplateHostContext(
  hostStyle: PreferencesState["hostStyle"],
  theme: PreferencesState["themeMode"],
) {
  // `ScenarioHostStyle` is wider than the seedable template ids, so narrow
  // against the SDK's own list rather than casting.
  const templateIds: readonly string[] = HOST_TEMPLATE_IDS;
  if (!templateIds.includes(hostStyle)) {
    return undefined;
  }
  const seeded = seedFromHostTemplate(hostStyle as HostTemplateId, {
    theme,
  }) as { hostContext?: Record<string, unknown> } | undefined;
  return seeded?.hostContext;
}

/**
 * The insets the selected host declares in its template `hostContext`, or
 * undefined when it declares none (or has no template), so the key stays out
 * of the default context.
 */
export function hostTemplateSafeAreaInsets(
  hostStyle: PreferencesState["hostStyle"],
  theme: PreferencesState["themeMode"],
) {
  const hostContext = hostTemplateHostContext(hostStyle, theme);
  return hostContext?.safeAreaInsets === undefined
    ? undefined
    : extractHostSafeAreaInsets(hostContext);
}

/**
 * The touch/hover fields the selected host declares in its template
 * `hostContext`, or undefined when it declares none (or has no template).
 */
export function hostTemplateDeviceCapabilities(
  hostStyle: PreferencesState["hostStyle"],
  theme: PreferencesState["themeMode"],
) {
  const declared = hostTemplateHostContext(
    hostStyle,
    theme,
  )?.deviceCapabilities;
  if (!declared || typeof declared !== "object" || Array.isArray(declared)) {
    return undefined;
  }
  const { hover, touch } = declared as { hover?: unknown; touch?: unknown };
  return {
    ...(typeof hover === "boolean" ? { hover } : {}),
    ...(typeof touch === "boolean" ? { touch } : {}),
  };
}
