export const sessionMetricSuccess =
  "text-[color:color-mix(in_oklab,var(--success)_45%,var(--card-foreground))]";
export const sessionMetricError =
  "text-[color:color-mix(in_oklab,var(--destructive)_45%,var(--card-foreground))]";
export const sessionMetricWarning =
  "text-[color:color-mix(in_oklab,var(--warning)_45%,var(--card-foreground))]";

export function sessionToolErrorTone(rate: number | null): string | undefined {
  if (rate == null) return undefined;
  return rate > 0 ? sessionMetricError : sessionMetricSuccess;
}
