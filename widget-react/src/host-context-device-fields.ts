import type { DeviceCapabilities, SafeAreaInsets } from "./widget-host";

const DESKTOP_CAPABILITIES: DeviceCapabilities = { hover: true, touch: false };

/**
 * `hostContext.deviceCapabilities` for the widget, or `undefined` to leave the
 * key out. Only fields someone set go out: the host config's declared
 * `touch`/`hover`, or a playground toggle moved off the desktop default (as
 * picking a phone or tablet device does). Setting `touch` alone must not make
 * the widget see `hover: true` too.
 */
export function resolveWidgetDeviceCapabilities({
  configured,
  playground,
}: {
  /** The host config's `hostContext.deviceCapabilities`, when it declares one. */
  configured: Partial<DeviceCapabilities> | undefined;
  /** The playground's touch/hover toggles; `undefined` outside the playground. */
  playground: DeviceCapabilities | undefined;
}): Partial<DeviceCapabilities> | undefined {
  const set: Partial<DeviceCapabilities> = {};
  for (const key of ["hover", "touch"] as const) {
    if (configured) {
      if (typeof configured[key] === "boolean") set[key] = configured[key];
    } else if (playground && playground[key] !== DESKTOP_CAPABILITIES[key]) {
      set[key] = playground[key];
    }
  }
  return Object.keys(set).length ? set : undefined;
}

/**
 * `hostContext.safeAreaInsets` for the widget, or `undefined` to leave the key
 * out. Insets go out only when the host config declares them or the user picks
 * a device preset or custom insets in the playground; nothing else fills in
 * zeros. A host whose MCP Apps capabilities say `safeAreaInsets: false` drops
 * even declared insets, unless the playground pick overrides it: that is a
 * phone simulator, not the emulated host.
 */
export function resolveWidgetSafeAreaInsets({
  configured,
  playground,
  hostSendsInsets,
  playgroundOverride,
}: {
  /** The host config's `hostContext.safeAreaInsets`, when it declares one. */
  configured: Partial<SafeAreaInsets> | undefined;
  /** The playground's insets; `undefined` outside the playground. */
  playground: SafeAreaInsets | undefined;
  hostSendsInsets: boolean;
  playgroundOverride: boolean;
}): SafeAreaInsets | undefined {
  if (!hostSendsInsets && !playgroundOverride) return undefined;
  if (configured) {
    // SEP-1865 requires all four edges once the key is present.
    return {
      top: configured.top ?? 0,
      right: configured.right ?? 0,
      bottom: configured.bottom ?? 0,
      left: configured.left ?? 0,
    };
  }
  return playgroundOverride ? playground : undefined;
}

/**
 * The context to hand `AppBridge.setHostContext` after `previous` was sent.
 * A host-context-changed notification lists only the keys present in the new
 * context, and the view merges it over what it already had, so a device field
 * the host stopped declaring would keep its old value in the view. Sending it
 * as `undefined` clears it there.
 */
export function withClearedDeviceFields<T extends object>(
  next: T,
  previous: object | undefined,
): T {
  const cleared: Record<string, undefined> = {};
  for (const key of ["deviceCapabilities", "safeAreaInsets"] as const) {
    if (previous && key in previous && !(key in next)) {
      cleared[key] = undefined;
    }
  }
  return Object.keys(cleared).length ? { ...next, ...cleared } : next;
}
