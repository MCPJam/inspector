import type { DeviceCapabilities, SafeAreaInsets } from "./widget-host";

const DESKTOP_CAPABILITIES: DeviceCapabilities = { hover: true, touch: false };

/**
 * `hostContext.deviceCapabilities` for the widget, or `undefined` to leave the
 * key out. Several hosts (Cursor, the Copilot web client) never send it, so a
 * widget there reads `undefined`, not "hover on, touch off". The playground
 * toggles only take over once they leave the desktop default, which is also
 * what picking a phone or tablet device does.
 */
export function resolveWidgetDeviceCapabilities({
  configured,
  playground,
}: {
  /** The host config's `hostContext.deviceCapabilities`, when it declares one. */
  configured: Partial<DeviceCapabilities> | undefined;
  /** The playground's touch/hover toggles; `undefined` outside the playground. */
  playground: DeviceCapabilities | undefined;
}): DeviceCapabilities | undefined {
  if (configured) {
    return {
      hover: configured.hover ?? DESKTOP_CAPABILITIES.hover,
      touch: configured.touch ?? DESKTOP_CAPABILITIES.touch,
    };
  }
  if (
    playground &&
    (playground.hover !== DESKTOP_CAPABILITIES.hover ||
      playground.touch !== DESKTOP_CAPABILITIES.touch)
  ) {
    return playground;
  }
  return undefined;
}

/**
 * `hostContext.safeAreaInsets` for the widget, or `undefined` to leave the key
 * out. A host whose MCP Apps capabilities say `safeAreaInsets: false` omits
 * the key entirely, so a widget there must not see four zeros. A device preset
 * or custom insets picked in the playground still win: that is a phone
 * simulator, not the emulated host.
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
    return {
      top: configured.top ?? 0,
      right: configured.right ?? 0,
      bottom: configured.bottom ?? 0,
      left: configured.left ?? 0,
    };
  }
  return playground ?? { top: 0, right: 0, bottom: 0, left: 0 };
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
