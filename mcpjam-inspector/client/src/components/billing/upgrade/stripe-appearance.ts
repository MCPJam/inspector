import type { CheckoutAppearance } from "./checkout-elements";

/**
 * Stripe's appearance API takes rgb/hex colors, while our tokens may be
 * oklch. Paint each token onto a 1px canvas and read back sRGB.
 */
function resolveToken(name: string, fallback: string): string {
  const raw = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  const context = document.createElement("canvas").getContext("2d");
  if (!raw || !context) return fallback;
  context.fillStyle = fallback;
  context.fillStyle = raw;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
  return `rgb(${r}, ${g}, ${b})`;
}

export function buildStripeAppearance(): CheckoutAppearance {
  const dark = document.documentElement.classList.contains("dark");
  return {
    theme: dark ? "night" : "stripe",
    variables: {
      colorPrimary: resolveToken("--primary", "#e0532b"),
      colorBackground: resolveToken(
        "--background",
        dark ? "#111111" : "#ffffff",
      ),
      colorText: resolveToken("--foreground", dark ? "#f5f5f5" : "#171717"),
      colorDanger: resolveToken("--destructive", "#dc2626"),
      fontFamily: getComputedStyle(document.body).fontFamily,
      borderRadius: "8px",
    },
  };
}
