import { useEffect } from "react";
import type { Project } from "@/state/app-types";
import {
  buildDefaultProjectConnectionConfig,
  buildDefaultProjectHostContext,
  pickProjectConnectionConfig,
  pickProjectHostContext,
} from "@/lib/client-config";
import { useClientConfigStore } from "@/stores/client-config-store";
import { useHostContextStore } from "@/stores/client-context-store";
import { usePreferencesStore } from "@/stores/preferences/preferences-provider";
import type { PreferencesState } from "@/stores/preferences/preferences-store";
import { useUIPlaygroundStore } from "@/stores/ui-playground-store";
import {
  seedFromHostTemplate,
  HOST_TEMPLATE_IDS,
  type HostTemplateId,
} from "@mcpjam/sdk/host-config/templates";
import { extractHostSafeAreaInsets } from "@/lib/client-config";

interface ProjectClientConfigSyncProps {
  activeProjectId: string;
  savedClientConfig?: Project["clientConfig"];
}

export function ProjectClientConfigSync({
  activeProjectId,
  savedClientConfig,
}: ProjectClientConfigSyncProps) {
  const themeMode = usePreferencesStore((state) => state.themeMode);
  const displayMode = useUIPlaygroundStore(
    (state) => state.globals.displayMode,
  );
  const locale = useUIPlaygroundStore((state) => state.globals.locale);
  const timeZone = useUIPlaygroundStore((state) => state.globals.timeZone);
  const hover = useUIPlaygroundStore((state) => state.capabilities.hover);
  const touch = useUIPlaygroundStore((state) => state.capabilities.touch);
  const hostStyle = usePreferencesStore((state) => state.hostStyle);
  const safeAreaPreset = useUIPlaygroundStore((state) => state.safeAreaPreset);
  const safeAreaTop = useUIPlaygroundStore((state) => state.safeAreaInsets.top);
  const safeAreaRight = useUIPlaygroundStore(
    (state) => state.safeAreaInsets.right,
  );
  const safeAreaBottom = useUIPlaygroundStore(
    (state) => state.safeAreaInsets.bottom,
  );
  const safeAreaLeft = useUIPlaygroundStore(
    (state) => state.safeAreaInsets.left,
  );

  useEffect(() => {
    const defaultConnectionConfig = buildDefaultProjectConnectionConfig();
    const defaultHostContext = buildDefaultProjectHostContext({
      theme: themeMode,
      displayMode,
      locale,
      timeZone,
      // Touch/hover and insets go out only when someone set them: the host
      // template's own values, or a playground toggle or device preset the
      // user picked. Nothing fills in "hover on, touch off" or four zeros for
      // a host that sends neither.
      deviceCapabilities: mergeDeviceCapabilities(
        hostTemplateDeviceCapabilities(hostStyle, themeMode),
        { hover, touch },
      ),
      // The device presets are a phone simulator — notch, island, gesture bar
      // — and they win as soon as the user picks one. Until then the emulated
      // host says what the real one says: Claude reports 12px on every edge,
      // most hosts omit the key entirely.
      safeAreaInsets:
        safeAreaPreset === "none"
          ? hostTemplateSafeAreaInsets(hostStyle, themeMode)
          : {
              top: safeAreaTop,
              right: safeAreaRight,
              bottom: safeAreaBottom,
              left: safeAreaLeft,
            },
    });

    useClientConfigStore.getState().loadProjectConfig({
      projectId: activeProjectId,
      defaultConfig: defaultConnectionConfig,
      savedConfig: savedClientConfig
        ? pickProjectConnectionConfig(savedClientConfig)
        : undefined,
    });
    useHostContextStore.getState().loadProjectHostContext({
      projectId: activeProjectId,
      defaultHostContext,
      savedHostContext: savedClientConfig
        ? pickProjectHostContext(savedClientConfig)
        : undefined,
    });
  }, [
    activeProjectId,
    savedClientConfig,
    themeMode,
    displayMode,
    locale,
    timeZone,
    hover,
    touch,
    hostStyle,
    safeAreaPreset,
    safeAreaTop,
    safeAreaRight,
    safeAreaBottom,
    safeAreaLeft,
  ]);

  return null;
}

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
function hostTemplateSafeAreaInsets(
  hostStyle: PreferencesState["hostStyle"],
  theme: PreferencesState["themeMode"],
) {
  const hostContext = hostTemplateHostContext(hostStyle, theme);
  return hostContext?.safeAreaInsets === undefined
    ? undefined
    : extractHostSafeAreaInsets(hostContext);
}

/**
 * The template's touch/hover with each toggle that left the desktop default
 * laid over it, so turning touch on for Claude keeps the `hover: true` Claude
 * declares. Undefined when neither supplies a flag.
 */
function mergeDeviceCapabilities(
  template: { hover?: boolean; touch?: boolean } | undefined,
  toggles: { hover: boolean; touch: boolean },
) {
  const merged = {
    ...template,
    ...(toggles.hover ? {} : { hover: false }),
    ...(toggles.touch ? { touch: true } : {}),
  };
  return Object.keys(merged).length ? merged : undefined;
}

/**
 * The touch/hover fields the selected host declares in its template
 * `hostContext`, or undefined when it declares none (or has no template).
 */
function hostTemplateDeviceCapabilities(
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
