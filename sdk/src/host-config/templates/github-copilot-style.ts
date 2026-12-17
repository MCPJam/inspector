// Desktop 1.8.0 on macOS. The host sends both halves of each `light-dark()`
// pair; the shadow values are not pairs and were only captured in dark.
export function getGithubCopilotStyleVariables(): Record<string, string> {
  return {
    "--color-background-primary": "light-dark(#fff, #101112)",
    "--color-background-secondary": "light-dark(#f7f8f8, #191b1d)",
    "--color-background-tertiary": "light-dark(#878a8d1f, #696c6e33)",
    "--color-background-inverse": "light-dark(#28292a, #424446)",
    "--color-background-ghost": "light-dark(#fff0, #0000)",
    "--color-background-info": "light-dark(#ddf4ff, #388bfd1a)",
    "--color-background-danger": "light-dark(#ffebe9, #f851491a)",
    "--color-background-success": "light-dark(#dafbe1, #2ea04326)",
    "--color-background-warning": "light-dark(#fff8c5, #bb800926)",
    "--color-background-disabled": "light-dark(#f1f2f2, #262729)",
    "--color-text-primary": "light-dark(#222324, #f4f5f7)",
    "--color-text-secondary": "light-dark(#606265, #95979a)",
    "--color-text-tertiary": "light-dark(#606265, #95979a)",
    "--color-text-inverse": "light-dark(#fff, #fff)",
    "--color-text-ghost":
      "light-dark(color-mix(in oklch, #606265 50%, transparent), color-mix(in oklch, #95979a 50%, transparent))",
    "--color-text-info": "light-dark(#0969da, #4493f8)",
    "--color-text-danger": "light-dark(#d1242f, #f85149)",
    "--color-text-success": "light-dark(#1a7f37, #3fb950)",
    "--color-text-warning": "light-dark(#9a6700, #d29922)",
    "--color-text-disabled": "light-dark(#878a8d, #696c6e)",
    "--color-border-primary": "light-dark(#0000002e, #ffffff2e)",
    "--color-border-secondary": "light-dark(#00000021, #ffffff1f)",
    "--color-border-tertiary":
      "light-dark(color-mix(in srgb, #d6d8dab3 30%, transparent), color-mix(in srgb, #424446b3 30%, transparent))",
    "--color-border-inverse": "light-dark(#878a8d, #696c6e)",
    "--color-border-ghost": "light-dark(#fff0, #0000)",
    "--color-border-info": "light-dark(#54aeff66, #388bfd66)",
    "--color-border-danger": "light-dark(#ff818266, #f8514966)",
    "--color-border-success": "light-dark(#4ac26b66, #2ea04366)",
    "--color-border-warning": "light-dark(#d4a72c66, #bb800966)",
    "--color-border-disabled": "light-dark(#878a8d1a, #696c6e1a)",
    "--color-ring-primary": "light-dark(#0969da, #1f6feb)",
    "--color-ring-secondary": "light-dark(#878a8d, #696c6e)",
    "--color-ring-inverse": "light-dark(#fff, #fff)",
    "--color-ring-info": "light-dark(#0969da, #1f6feb)",
    "--color-ring-danger": "light-dark(#cf222e, #da3633)",
    "--color-ring-success": "light-dark(#1a7f37, #238636)",
    "--color-ring-warning": "light-dark(#9a6700, #9e6a03)",
    "--font-sans":
      '-apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji"',
    "--font-mono":
      '"Monaspace Neon", ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
    "--font-weight-normal": "400",
    "--font-weight-medium": "500",
    "--font-weight-semibold": "600",
    "--font-text-xs-size": "12px",
    "--font-text-sm-size": "13px",
    "--font-text-md-size": "14px",
    "--font-text-lg-size": "16px",
    "--font-heading-xs-size": "16px",
    "--font-heading-sm-size": "20px",
    "--font-heading-md-size": "20px",
    "--font-heading-lg-size": "32px",
    "--font-heading-xl-size": "40px",
    "--font-text-xs-line-height": "1.3333",
    "--font-text-sm-line-height": "20px",
    "--font-text-md-line-height": "1.4285",
    "--font-text-lg-line-height": "1.5",
    "--font-heading-xs-line-height": "1.5",
    "--font-heading-sm-line-height": "1.6",
    "--font-heading-md-line-height": "1.6",
    "--font-heading-lg-line-height": "1.5",
    "--font-heading-xl-line-height": "1.4",
    "--border-radius-xs": "4px",
    "--border-radius-sm": "6px",
    "--border-radius-md": "8px",
    "--border-radius-lg": "12px",
    "--border-radius-full": "9999.008px",
    "--shadow-hairline": "0 0 0 1px #3d3f40",
    "--shadow-sm": "0 1px 1px 0 #03040599, 0 1px 3px 0 #03040599",
    "--shadow-md": "0 1px 1px 0 #03040566, 0 3px 6px 0 #030405cc",
    "--shadow-lg":
      "0 0 0 1px #424446, 0 6px 12px -3px #03040566, 0 6px 18px 0 #03040566",
  };
}

// Copilot Desktop 1.8.0 on macOS (9T0M-Y6ZG). The captured URLs only
// work during the host session. Prefer installed faces, then the pinned
// upstream WOFF2 files if the widget's font policy permits them.
const MONASPACE_BASE =
  "https://cdn.jsdelivr.net/gh/githubnext/monaspace@v1.400/fonts/Web%20Fonts/Static%20Web%20Fonts/Monaspace%20Neon";
const EXTENDED_RANGE =
  "U+0129, U+01A0-01A1, U+01AF-01B0, U+0370-03FF, U+0400-04FF, U+1E00-1EFF, U+2190-22FF, U+2500-25FC, U+25FF, U+2700-27FF";
const NEON_FACES = [
  ["Regular", 400, "normal"],
  ["Italic", 400, "italic"],
  ["Medium", 500, "normal"],
  ["SemiBold", 600, "normal"],
  ["Bold", 700, "normal"],
] as const;

export const GITHUB_COPILOT_FONT_CSS = ["", EXTENDED_RANGE]
  .flatMap((range) =>
    NEON_FACES.map(([name, weight, style]) => {
      const face = `MonaspaceNeon-${name}`;
      return `@font-face{font-family:"Monaspace Neon";font-style:${style};font-weight:${weight};font-display:swap;src:local("${face}"),url("${MONASPACE_BASE}/${face}.woff2") format("woff2")${range ? `;unicode-range:${range}` : ""}}`;
    })
  )
  .join("\n");
