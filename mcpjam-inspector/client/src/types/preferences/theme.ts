export const THEME_MODE_OPTIONS = [
  {
    label: "Light",
    value: "light",
  },
  {
    label: "Dark",
    value: "dark",
  },
] as const;

export const THEME_MODE_VALUES = THEME_MODE_OPTIONS.map((m) => m.value);

export type ThemeMode = (typeof THEME_MODE_VALUES)[number];

export type ThemePreference = ThemeMode | "system";

// --- generated:themePresets:start ---

export const THEME_PRESET_OPTIONS = [
  {
    label: "Default",
    value: "default",
  },
  {
    label: "Brutalist",
    value: "brutalist",
  },
  {
    label: "Soft Pop",
    value: "soft-pop",
  },
  {
    label: "Tangerine",
    value: "tangerine",
  },
  {
    label: "Graphite",
    value: "graphite",
  },
  {
    label: "High Contrast",
    value: "high-contrast",
  },
  {
    label: "Warm Ash",
    value: "warm-ash",
  },
  {
    label: "Midnight",
    value: "midnight",
  },
  {
    label: "Moss",
    value: "moss",
  },
] as const;

export const THEME_PRESET_VALUES = THEME_PRESET_OPTIONS.map((p) => p.value);

export type ThemePreset = (typeof THEME_PRESET_OPTIONS)[number]["value"];

// --- generated:themePresets:end ---
