import { describe, it, expect } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { getInitialThemePreset } from "@/lib/theme-utils";
import {
  PreferencesStoreProvider,
  usePreferencesStore,
  usePreferencesStoreWithDefaults,
} from "../preferences-provider";
import { THEME_PRESET_KEY } from "../preferences-store";

function StrictThemeReader() {
  const themeMode = usePreferencesStore((s) => s.themeMode);
  return <span data-testid="theme">{themeMode}</span>;
}

function TolerantThemeReader() {
  const themeMode = usePreferencesStoreWithDefaults((s) => s.themeMode);
  return <span data-testid="theme">{themeMode}</span>;
}

function ThemePresetControls() {
  const setThemePreset = usePreferencesStore((state) => state.setThemePreset);
  return (
    <>
      <button onClick={() => setThemePreset("graphite")}>Graphite</button>
      <button onClick={() => setThemePreset("high-contrast")}>
        High Contrast
      </button>
    </>
  );
}

describe("usePreferencesStore", () => {
  it("throws without a provider so real dependencies fail loudly", () => {
    expect(() => render(<StrictThemeReader />)).toThrow(
      "Missing PreferencesStoreProvider",
    );
  });

  it("reads through the provider", () => {
    render(
      <PreferencesStoreProvider themeMode="dark" themePreset="default">
        <StrictThemeReader />
      </PreferencesStoreProvider>,
    );
    expect(screen.getByTestId("theme").textContent).toBe("dark");
  });

  it("applies and persists both dark theme presets independently of the mode", () => {
    const root = document.documentElement;
    render(
      <PreferencesStoreProvider themeMode="dark" themePreset="default">
        <StrictThemeReader />
        <ThemePresetControls />
      </PreferencesStoreProvider>,
    );

    try {
      fireEvent.click(screen.getByRole("button", { name: "Graphite" }));
      expect(root).toHaveAttribute("data-theme-preset", "graphite");
      expect(getInitialThemePreset()).toBe("graphite");

      fireEvent.click(screen.getByRole("button", { name: "High Contrast" }));
      expect(root).toHaveAttribute("data-theme-preset", "high-contrast");
      expect(getInitialThemePreset()).toBe("high-contrast");
      expect(screen.getByTestId("theme").textContent).toBe("dark");
    } finally {
      root.removeAttribute("data-theme-preset");
      localStorage.removeItem(THEME_PRESET_KEY);
    }
  });
});

describe("usePreferencesStoreWithDefaults", () => {
  it("falls back to the defaults instead of throwing without a provider", () => {
    // The point of the hook: a presentational leaf rendered bare in a unit
    // test reads "light" rather than crashing the render.
    render(<TolerantThemeReader />);
    expect(screen.getByTestId("theme").textContent).toBe("light");
  });

  it("prefers the provider's value when there is one", () => {
    render(
      <PreferencesStoreProvider themeMode="dark" themePreset="default">
        <TolerantThemeReader />
      </PreferencesStoreProvider>,
    );
    expect(screen.getByTestId("theme").textContent).toBe("dark");
  });

  it("does not leak a provider value into a later provider-less render", () => {
    // The fallback store is module-level and shared, so a provider render
    // must not write into it and change what the next bare render sees.
    const { unmount } = render(
      <PreferencesStoreProvider themeMode="dark" themePreset="default">
        <TolerantThemeReader />
      </PreferencesStoreProvider>,
    );
    expect(screen.getByTestId("theme").textContent).toBe("dark");
    unmount();

    render(<TolerantThemeReader />);
    expect(screen.getByTestId("theme").textContent).toBe("light");
  });
});
