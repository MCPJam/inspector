import { Check } from "lucide-react";
import { Badge } from "@mcpjam/design-system/badge";
import { Separator } from "@mcpjam/design-system/separator";
import { cn } from "@mcpjam/design-system/cn";
import { RadioGroup, RadioGroupItem } from "@mcpjam/design-system/radio-group";
import { formatMinorAmount } from "@/lib/currency";
import type {
  BillingInterval,
  PlanCatalogEntry,
} from "@/hooks/useOrganizationBilling";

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
  /** From `getAnnualDiscountPercent`. */
  savingsPercent: number;
  disabled?: boolean;
  onChange: (interval: BillingInterval) => void;
}) {
  const { monthly, annual } = props.entry.prices;
  const money = (cents: number) => formatMinorAmount(cents, props.currency);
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
      detail: `${money(Math.round(annual / 12))}/mo, billed ${money(annual)} yearly`,
      badge:
        props.savingsPercent > 0 ? `Save ${props.savingsPercent}%` : undefined,
    });
  }
  if (monthly != null && props.available.includes("monthly")) {
    options.push({
      id: "monthly",
      title: "Monthly",
      detail: `${money(monthly)}/mo, billed monthly`,
    });
  }
  return (
    <RadioGroup
      aria-label="Billing interval"
      value={props.interval}
      disabled={props.disabled}
      onValueChange={(value) => props.onChange(value as BillingInterval)}
      className="grid grid-cols-2 gap-2"
    >
      {options.map((option) => {
        const selected = props.interval === option.id;
        const id = `upgrade-interval-${option.id}`;
        return (
          <label
            key={option.id}
            htmlFor={id}
            className={cn(
              "flex cursor-pointer gap-3 rounded-lg border p-3 transition-colors has-[:disabled]:cursor-default has-[:disabled]:opacity-60",
              selected
                ? "border-primary bg-primary/10"
                : "bg-card hover:bg-accent",
            )}
          >
            <RadioGroupItem id={id} value={option.id} className="mt-0.5" />
            <span className="min-w-0 flex-1">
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
            </span>
          </label>
        );
      })}
    </RadioGroup>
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
        <dd>{formatMinorAmount(price, props.currency)}</dd>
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
          {props.stripeTotals?.total ??
            formatMinorAmount(price, props.currency)}
        </dd>
      </div>
      <p className="text-xs text-foreground/80">
        Renews at {formatMinorAmount(price, props.currency)}
        {unit} per {period}. Cancel anytime in Billing.
      </p>
    </dl>
  );
}
