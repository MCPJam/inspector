import type { CheckoutAppearance } from "./checkout-elements";

/**
 * Stripe's appearance API takes rgb/hex colors, while our tokens may be
 * oklch. Paint each token onto a 1px canvas and read back sRGB.
 */
function resolveToken(name: string): string | undefined {
  const raw = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  const context = document.createElement("canvas").getContext("2d");
  if (!raw || !context) return undefined;
  context.fillStyle = raw;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
  return `rgb(${r}, ${g}, ${b})`;
}

export function buildStripeAppearance(): CheckoutAppearance {
  const dark = document.documentElement.classList.contains("dark");
  const tokens = {
    colorPrimary: resolveToken("--primary"),
    colorBackground: resolveToken("--background"),
    colorText: resolveToken("--foreground"),
    colorDanger: resolveToken("--destructive"),
  };
  const variables: Record<string, string> = {
    fontFamily: getComputedStyle(document.body).fontFamily,
    borderRadius: "8px",
  };
  // An unresolved token falls back to Stripe's own theme color.
  for (const [key, value] of Object.entries(tokens))
    if (value) variables[key] = value;
  return { theme: dark ? "night" : "stripe", variables };
}
