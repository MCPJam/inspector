import { describe, expect, it } from "vitest";
import {
  resolveWidgetDeviceCapabilities,
  resolveWidgetSafeAreaInsets,
  withClearedDeviceFields,
} from "../host-context-device-fields";

const desktop = { hover: true, touch: false };
const notch = { top: 44, bottom: 34, left: 0, right: 0 };

describe("resolveWidgetDeviceCapabilities", () => {
  it("omits the key when the host config declares none and the toggles sit on the desktop default", () => {
    expect(
      resolveWidgetDeviceCapabilities({
        configured: undefined,
        playground: desktop,
      }),
    ).toBeUndefined();
    expect(
      resolveWidgetDeviceCapabilities({
        configured: undefined,
        playground: undefined,
      }),
    ).toBeUndefined();
  });

  it("sends changed playground toggles", () => {
    expect(
      resolveWidgetDeviceCapabilities({
        configured: undefined,
        playground: { hover: false, touch: true },
      }),
    ).toEqual({ hover: false, touch: true });
  });

  it("sends only the fields the host config declares", () => {
    expect(
      resolveWidgetDeviceCapabilities({
        configured: { touch: true },
        playground: undefined,
      }),
    ).toEqual({ touch: true });
  });

  it("sends only the playground toggle that left the desktop default", () => {
    expect(
      resolveWidgetDeviceCapabilities({
        configured: undefined,
        playground: { hover: true, touch: true },
      }),
    ).toEqual({ touch: true });
  });
});

describe("resolveWidgetSafeAreaInsets", () => {
  it("omits the key when the host does not send insets and no preset is picked", () => {
    expect(
      resolveWidgetSafeAreaInsets({
        configured: { top: 0, right: 0, bottom: 0, left: 0 },
        playground: { top: 0, right: 0, bottom: 0, left: 0 },
        hostSendsInsets: false,
        playgroundOverride: false,
      }),
    ).toBeUndefined();
  });

  it("sends a picked preset on a host that does not send insets", () => {
    expect(
      resolveWidgetSafeAreaInsets({
        configured: undefined,
        playground: notch,
        hostSendsInsets: false,
        playgroundOverride: true,
      }),
    ).toEqual(notch);
  });

  it("sends no zeros for a host that sends insets but declares no value", () => {
    expect(
      resolveWidgetSafeAreaInsets({
        configured: undefined,
        playground: { top: 0, right: 0, bottom: 0, left: 0 },
        hostSendsInsets: true,
        playgroundOverride: false,
      }),
    ).toBeUndefined();
  });
});

describe("withClearedDeviceFields", () => {
  it("sends a field the host stopped declaring as undefined", () => {
    const next = withClearedDeviceFields(
      { theme: "light" },
      { theme: "light", safeAreaInsets: notch, deviceCapabilities: desktop },
    );
    expect(next).toHaveProperty("safeAreaInsets", undefined);
    expect(next).toHaveProperty("deviceCapabilities", undefined);
  });

  it("leaves the context alone when nothing was removed", () => {
    const next = { theme: "light", safeAreaInsets: notch };
    expect(withClearedDeviceFields(next, { theme: "dark" })).toBe(next);
    expect(withClearedDeviceFields(next, undefined)).toBe(next);
  });
});
