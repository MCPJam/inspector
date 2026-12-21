/**
 * The host context a client's Apps receive, built from the client's saved
 * `hostContext` the way the MCP Apps renderer (`widget-react`'s
 * `mcp-apps-renderer.tsx`) builds it on a page with no Playground emulation:
 * the value the client saved where it saved one, its MCP Apps matrix for the
 * display modes and safe areas, and fixed defaults for an unsaved theme,
 * locale and time zone, where the renderer would use the browser's own.
 *
 * It is the host's side of the context, as data a page hands the renderer.
 * Each App still narrows the display modes to its own, and the renderer still
 * merges its host style's variables under `styles` and supplies a `platform`
 * when the client saved none.
 */
import { mcpAppsCapabilitiesSchema } from "@mcpjam/sdk/host-compat";
import {
  findBuiltInStyleCapabilities,
  resolveMcpAppsCapabilities,
} from "../host-style-capabilities";

type DisplayMode = "inline" | "pip" | "fullscreen";
type Insets = { top: number; right: number; bottom: number; left: number };

export interface PresentedHostContext {
  theme: "light" | "dark";
  displayMode: DisplayMode;
  availableDisplayModes: DisplayMode[];
  locale: string;
  timeZone: string;
  platform?: "web" | "desktop" | "mobile";
  deviceCapabilities?: { hover?: boolean; touch?: boolean };
  safeAreaInsets?: Insets;
  /** As the client saved them. */
  styles?: Record<string, unknown>;
}

/** The modes a client that saves no list allows (`extractHostDisplayModes`). */
const DISPLAY_MODES: readonly DisplayMode[] = ["inline", "pip", "fullscreen"];
const PLATFORMS = ["web", "desktop", "mobile"] as const;

export function presentedHostContext(client: {
  hostStyle?: unknown;
  mcpProfile?: unknown;
  hostContext?: unknown;
}): PresentedHostContext {
  const saved = isRecord(client.hostContext) ? client.hostContext : {};
  const matrix = resolveMcpAppsCapabilities(
    {
      profile: {
        apps: { mcpAppsOverrides: savedOverrides(client.mcpProfile) },
      },
      hostStyle: typeof client.hostStyle === "string" ? client.hostStyle : null,
    },
    findBuiltInStyleCapabilities,
  );
  const configured = savedDisplayModes(saved.availableDisplayModes);
  // The saved modes the matrix allows, else the matrix's own.
  const allowed = matrix.availableDisplayModes.filter((mode) =>
    configured.includes(mode),
  );
  const availableDisplayModes = allowed.length
    ? allowed
    : [...matrix.availableDisplayModes];
  const savedMode = DISPLAY_MODES.find((mode) => mode === saved.displayMode);
  const platform = PLATFORMS.find((value) => value === saved.platform);
  const deviceCapabilities = savedDeviceCapabilities(saved.deviceCapabilities);
  // A host whose matrix says it sends no insets drops even saved ones.
  const safeAreaInsets =
    matrix.safeAreaInsets === false
      ? undefined
      : savedInsets(saved.safeAreaInsets);
  return {
    // Unsaved theme, locale and time zone get fixed defaults, so a run is
    // reproducible. The Playground's renderer uses the browser's own instead.
    theme: saved.theme === "dark" ? "dark" : "light",
    displayMode: clamp(
      clamp(savedMode ?? "inline", configured),
      availableDisplayModes,
    ),
    availableDisplayModes,
    locale: typeof saved.locale === "string" ? saved.locale : "en-US",
    timeZone: typeof saved.timeZone === "string" ? saved.timeZone : "UTC",
    ...(platform ? { platform } : {}),
    ...(deviceCapabilities ? { deviceCapabilities } : {}),
    ...(safeAreaInsets ? { safeAreaInsets } : {}),
    ...(isRecord(saved.styles) ? { styles: saved.styles } : {}),
  };
}

/** The saved matrix override; one that does not parse leaves the style's preset. */
function savedOverrides(mcpProfile: unknown) {
  const apps = isRecord(mcpProfile) ? mcpProfile.apps : undefined;
  const parsed = mcpAppsCapabilitiesSchema.safeParse(
    isRecord(apps) ? apps.mcpAppsOverrides : undefined,
  );
  return parsed.success ? parsed.data : undefined;
}

/** In the client's own order, which picks the mode a saved one clamps to. */
function savedDisplayModes(value: unknown): DisplayMode[] {
  if (!Array.isArray(value)) return [...DISPLAY_MODES];
  const modes = value.filter((mode): mode is DisplayMode =>
    DISPLAY_MODES.some((known) => known === mode),
  );
  return modes.length ? modes : ["inline"];
}

function clamp(mode: DisplayMode, modes: readonly DisplayMode[]): DisplayMode {
  return modes.includes(mode) ? mode : (modes[0] ?? "inline");
}

/** Only the fields the client set: `touch` alone must not add `hover`. */
function savedDeviceCapabilities(value: unknown) {
  if (!isRecord(value)) return undefined;
  const set: { hover?: boolean; touch?: boolean } = {};
  if (typeof value.hover === "boolean") set.hover = value.hover;
  if (typeof value.touch === "boolean") set.touch = value.touch;
  return Object.keys(set).length ? set : undefined;
}

/** SEP-1865 requires all four edges once the key is present. */
function savedInsets(value: unknown): Insets | undefined {
  if (!isRecord(value)) return undefined;
  const edge = (side: keyof Insets) => {
    const inset = value[side];
    return typeof inset === "number" ? inset : 0;
  };
  return {
    top: edge("top"),
    right: edge("right"),
    bottom: edge("bottom"),
    left: edge("left"),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
