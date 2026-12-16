import {
  createContext,
  useContext,
  useState,
  useSyncExternalStore,
} from "react";
import { CANIUSE_THEME_KEY } from "@/shared/caniuse-theme";
import type { ThemeMode, ThemePreference } from "@/types/preferences/theme";
import { isCaniuseLandingHost } from "./vanity-landing-hosts";
import { resolveThemeMode } from "./theme-mode";

export const CaniuseTheme = createContext<ThemeMode>("dark");

export function useCaniuseMode() {
  return useContext(CaniuseTheme);
}

function initialPreference(): ThemePreference {
  try {
    const value = localStorage.getItem(CANIUSE_THEME_KEY);
    if (value === "light" || value === "dark") return value;
  } catch {
    return "system";
  }
  return "system";
}

function subscribe(onChange: () => void) {
  const media = window.matchMedia?.("(prefers-color-scheme: dark)");
  media?.addEventListener("change", onChange);
  return () => media?.removeEventListener("change", onChange);
}

export function useCaniuseTheme() {
  const [preference, setPreference] = useState(initialPreference);
  const mode = useSyncExternalStore(subscribe, () =>
    resolveThemeMode(preference),
  );

  function choose(value: string) {
    if (value !== "system" && value !== "light" && value !== "dark") return;
    setPreference(value);
    if (isCaniuseLandingHost(window.location.hostname)) {
      document.documentElement.style.colorScheme =
        value === "system" ? "" : value;
    }
    try {
      if (value === "system") localStorage.removeItem(CANIUSE_THEME_KEY);
      else localStorage.setItem(CANIUSE_THEME_KEY, value);
    } catch {
      console.debug("Cannot save caniuse theme. Using it for this page only.");
    }
  }

  return { preference, mode, choose };
}
