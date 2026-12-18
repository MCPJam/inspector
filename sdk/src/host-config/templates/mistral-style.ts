/**
 * Mistral (Le Chat) host style variables — Node-safe copy.
 *
 * Verbatim port of `getMistralStyleVariables` + its var map from the inspector
 * client's `client/src/config/mistral-client-context.ts`, so the mistral
 * host-template seed can run in Node. The client re-exports
 * `getMistralStyleVariables` from here for a single source of truth.
 *
 * Both themes are captured from Le Chat's
 * `ui/notifications/host-context-changed` payload, re-probed 2026-09-02. The
 * light column used to be hand-mirrored from dark; it is now measured, which
 * is why every light value moved in that pass.
 *
 * That capture also dropped Le Chat's four proprietary keys
 * (`--bg-badge-orange`, `--bg-basic-orange-strong`, `--bg-brand-500`,
 * `--text-white-default`) — the only ones outside the MCP Apps key list — so
 * the surface is 15 keys, down from 19.
 *
 * On 2026-12-17 (run B5VH-PEQZ in dark, plus a light capture the same day) it
 * sent 70 keys, all from the spec list: the 15 colors plus fonts, radii,
 * shadows, rings and the info, danger, success and warning backgrounds and
 * borders. A single string is a value both themes share.
 */

const MISTRAL_LIGHT_DARK_VARS: Record<
  string,
  string | [light: string, dark: string]
> = {
  "--color-background-primary": ["#fff", "#101013"],
  "--color-background-secondary": ["#fbfbf8", "#1a1a1e"],
  "--color-background-tertiary": ["#f5f4ef", "#2c2c30"],
  "--color-background-inverse": ["#1a1a1e", "#fff"],
  "--color-background-ghost": ["#201f1c00", "#fff0"],
  "--color-background-info": ["#f0f7ff", "#14263d80"],
  "--color-background-danger": ["#fff1f0", "#41191680"],
  "--color-background-success": ["#effcf7", "#11322680"],
  "--color-background-warning": ["#fff9e5", "#362a1280"],
  "--color-background-disabled": ["#201f1c14", "#ffffff14"],
  "--color-text-primary": ["#201f1c", "#fff"],
  "--color-text-secondary": ["#615f57", "#ccccd1"],
  "--color-text-tertiary": ["#928f86", "#6d6d78"],
  "--color-text-inverse": ["#fff", "#101013"],
  "--color-text-ghost": ["#201f1c4d", "#494950"],
  "--color-text-info": ["#0262bf", "#55b3fb"],
  "--color-text-danger": ["#b80f00", "#f66c60"],
  "--color-text-success": ["#266e51", "#44ba82"],
  "--color-text-warning": ["#8e6101", "#ffaf01"],
  "--color-text-disabled": ["#201f1c4d", "#494950"],
  "--color-border-primary": ["#201f1c1a", "#ffffff1a"],
  "--color-border-secondary": ["#201f1c26", "#ffffff26"],
  "--color-border-tertiary": ["#201f1c40", "#ffffff40"],
  "--color-border-inverse": ["#fff3", "#201f1c1a"],
  "--color-border-info": ["#2a9af0", "#55b3fb"],
  "--color-border-danger": ["#f43625", "#f66c60"],
  "--color-border-success": ["#3aa77a", "#318e68"],
  "--color-border-warning": ["#eba100", "#ffaf01"],
  "--color-ring-primary": "#14263d66",
  "--color-ring-secondary": ["#201f1c66", "#ffffff73"],
  "--color-ring-info": ["#2a9af0", "#55b3fb"],
  "--color-ring-danger": "#41191666",
  "--font-sans":
    '"Inter", "Inter Fallback", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "Noto Sans", Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"',
  "--font-mono":
    'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
  "--font-weight-normal": "400",
  "--font-weight-medium": "500",
  "--font-weight-semibold": "600",
  "--font-weight-bold": "700",
  "--font-text-xs-size": ".75rem",
  "--font-text-sm-size": ".875rem",
  "--font-text-md-size": "1rem",
  "--font-text-lg-size": "1.125rem",
  "--font-heading-xs-size": ".75rem",
  "--font-heading-sm-size": ".875rem",
  "--font-heading-md-size": "1rem",
  "--font-heading-lg-size": "1.125rem",
  "--font-heading-xl-size": "1.25rem",
  "--font-heading-2xl-size": "1.5rem",
  "--font-heading-3xl-size": "2rem",
  "--font-text-xs-line-height": "calc(1 / .75)",
  "--font-text-sm-line-height": "calc(1.25 / .875)",
  "--font-text-md-line-height": "calc(1.5 / 1)",
  "--font-text-lg-line-height": "calc(1.75 / 1.125)",
  "--font-heading-xs-line-height": "calc(1 / .75)",
  "--font-heading-sm-line-height": "calc(1.25 / .875)",
  "--font-heading-md-line-height": "calc(1.5 / 1)",
  "--font-heading-lg-line-height": "calc(1.75 / 1.125)",
  "--font-heading-xl-line-height": "calc(1.75 / 1.25)",
  "--font-heading-2xl-line-height": "2rem",
  "--font-heading-3xl-line-height": "2.5rem",
  "--border-radius-xs": ".125rem",
  "--border-radius-sm": "6px",
  "--border-radius-md": "8px",
  "--border-radius-lg": "10px",
  "--border-radius-xl": "14px",
  "--border-radius-full": "9999px",
  "--shadow-hairline": "0 1px #0000000d",
  "--shadow-sm": "0 1px 3px 0 #0000001a, 0 1px 2px -1px #0000001a",
  "--shadow-md": "0 4px 6px -1px #0000001a, 0 2px 4px -2px #0000001a",
  "--shadow-lg": "0 10px 15px -3px #0000001a, 0 4px 6px -4px #0000001a",
};

export function getMistralStyleVariables(
  theme: "light" | "dark"
): Record<string, string> {
  const idx = theme === "light" ? 0 : 1;
  const resolved: Record<string, string> = {};
  for (const [key, value] of Object.entries(MISTRAL_LIGHT_DARK_VARS)) {
    resolved[key] = typeof value === "string" ? value : value[idx];
  }
  return resolved;
}

export const MISTRAL_FONT_CSS = ``;
