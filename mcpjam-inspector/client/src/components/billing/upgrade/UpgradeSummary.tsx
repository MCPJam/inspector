import { Check } from "lucide-react";
import { Badge } from "@mcpjam/design-system/badge";
import { Separator } from "@mcpjam/design-system/separator";
import { cn } from "@mcpjam/design-system/cn";
import type {
  BillingInterval,
  PlanCatalogEntry,
} from "@/hooks/useOrganizationBilling";

export function formatCents(cents: number, currency = "usd") {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
  }).format(cents / 100);
}

function annualSavingsPercent(entry: PlanCatalogEntry) {
  const { monthly, annual } = entry.prices;
  if (!monthly || annual == null) return 0;
  return Math.round(((monthly * 12 - annual) / (monthly * 12)) * 100);
}

export function UpgradeChecklist(props: { entry: PlanCatalogEntry }) {
  const features = (props.entry.display?.features ?? []).filter(
    (feature) => feature.included,
  );
  return (
    <ul className="grid gap-3" data-testid="upgrade-checklist">
      {features.map((feature) => (
        <li key={feature.key} className="flex gap-3 text-sm">
          <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-success/15 text-success">
            <Check className="size-3" strokeWidth={3} aria-hidden />
          </span>
          <span>
            {feature.label}
            {feature.detail ? (
              <span className="block text-xs text-foreground/80">
                {feature.detail}
              </span>
            ) : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function UpgradeIntervalChoice(props: {
  entry: PlanCatalogEntry;
  /** Intervals self-serve checkout sells for this plan. */
  available: readonly BillingInterval[];
  interval: BillingInterval;
  currency: string;
  disabled?: boolean;
  onChange: (interval: BillingInterval) => void;
}) {
  const { monthly, annual } = props.entry.prices;
  const savings = annualSavingsPercent(props.entry);
  const options: Array<{
    id: BillingInterval;
    title: string;
    detail: string;
    badge?: string;
  }> = [];
  if (annual != null && props.available.includes("annual")) {
    options.push({
      id: "annual",
      title: "Annual",
      detail: `${formatCents(Math.round(annual / 12), props.currency)}/mo, billed ${formatCents(annual, props.currency)} yearly`,
      badge: savings > 0 ? `Save ${savings}%` : undefined,
    });
  }
  if (monthly != null && props.available.includes("monthly")) {
    options.push({
      id: "monthly",
      title: "Monthly",
      detail: `${formatCents(monthly, props.currency)}/mo, billed monthly`,
    });
  }
  return (
    <div
      role="radiogroup"
      aria-label="Billing interval"
      onKeyDown={(event) => {
        const step =
          event.key === "ArrowRight" || event.key === "ArrowDown"
            ? 1
            : event.key === "ArrowLeft" || event.key === "ArrowUp"
              ? -1
              : 0;
        if (!step || props.disabled || options.length < 2) return;
        event.preventDefault();
        const index = options.findIndex((o) => o.id === props.interval);
        const next = options[(index + step + options.length) % options.length];
        props.onChange(next.id);
        event.currentTarget
          .querySelector<HTMLButtonElement>(`[data-interval="${next.id}"]`)
          ?.focus();
      }}
      className="grid grid-cols-2 gap-2"
    >
      {options.map((option) => {
        const selected = props.interval === option.id;
        return (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            data-interval={option.id}
            disabled={props.disabled}
            onClick={() => props.onChange(option.id)}
            className={cn(
              "rounded-lg border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60",
              selected
                ? "border-primary bg-primary/10"
                : "bg-card hover:bg-accent",
            )}
          >
            <span className="flex items-center justify-between gap-2 text-sm font-medium">
              {option.title}
              {option.badge ? (
                <Badge variant={selected ? "default" : "secondary"}>
                  {option.badge}
                </Badge>
              ) : null}
            </span>
            <span className="mt-1 block text-xs text-foreground/80">
              {option.detail}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function UpgradeTotals(props: {
  entry: PlanCatalogEntry;
  interval: BillingInterval;
  currency: string;
  /** Stripe's formatted totals once it has the address; null before. */
  stripeTotals: { tax: string | null; total: string } | null;
}) {
  const price = props.entry.prices[props.interval] ?? 0;
  const period = props.interval === "annual" ? "year" : "month";
  // Per-seat prices are per member; Stripe's total covers every seat.
  const unit = props.entry.billingModel === "per_seat" ? " per seat" : "";
  return (
    <dl className="space-y-2 text-sm" data-testid="upgrade-totals">
      <div className="flex justify-between gap-4">
        <dt className="text-foreground/80">
          {props.entry.displayName}, 1 {period}
          {unit}
        </dt>
        <dd>{formatCents(price, props.currency)}</dd>
      </div>
      <div className="flex justify-between gap-4">
        <dt className="text-foreground/80">Sales tax</dt>
        <dd className="text-foreground/80">
          {props.stripeTotals?.tax ?? "Calculated from your address"}
        </dd>
      </div>
      <Separator className="my-3" />
      <div className="flex items-baseline justify-between gap-4">
        <dt className="font-medium">Due today</dt>
        <dd
          className="text-xl font-semibold tabular-nums"
          data-testid="upgrade-due-today"
        >
          {props.stripeTotals?.total ?? formatCents(price, props.currency)}
        </dd>
      </div>
      <p className="text-xs text-foreground/80">
        Renews at {formatCents(price, props.currency)}
        {unit} per {period}. Cancel anytime in Billing.
      </p>
    </dl>
  );
}
