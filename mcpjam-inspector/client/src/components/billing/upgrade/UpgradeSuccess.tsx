import { useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import type { UpgradeBenefit } from "./upgrade-benefits";

export type UpgradeReceipt = {
  plan: string;
  price: string;
  /** What Stripe charged, when this page took the payment. */
  paid?: string;
  tax: string | null;
  renews: string;
};

export function UpgradeSuccess(props: {
  planName: string;
  organizationName?: string;
  items: UpgradeBenefit[];
  receipt?: UpgradeReceipt;
  onContinue: () => void;
  children?: React.ReactNode;
}) {
  return (
    <section className="space-y-6" data-testid="upgrade-success">
      <div className="relative grid size-14 place-items-center">
        <span
          aria-hidden
          className="absolute inset-0 rounded-full bg-success/20 motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-150 motion-safe:duration-1000 motion-safe:fill-mode-both motion-safe:delay-700"
        />
        <span className="relative grid size-11 place-items-center rounded-full bg-success text-success-foreground motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-50 motion-safe:duration-700 motion-safe:fill-mode-both motion-safe:delay-700">
          <Check className="size-6" strokeWidth={3} aria-hidden />
        </span>
      </div>
      <div className="space-y-2 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-900 motion-safe:fill-mode-both motion-safe:delay-1000">
        <h2 className="text-2xl font-semibold tracking-tight">
          Welcome to {props.planName}
        </h2>
        <p className="text-sm font-medium">{props.organizationName}</p>
        <p className="text-sm text-foreground/80">
          Your plan is active, and everything below is ready to use now.
        </p>
      </div>
      <div className="rounded-lg border bg-card text-sm motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:delay-1300 motion-safe:duration-900 motion-safe:fill-mode-both">
        {props.items.length > 0 ? (
          <ul className="grid gap-2 p-4">
            {props.items.map((item) => (
              <li key={item.key} className="flex items-center gap-2.5">
                <Check
                  className="size-4 shrink-0 text-success"
                  strokeWidth={3}
                  aria-hidden
                />
                {item.title}
              </li>
            ))}
          </ul>
        ) : null}
        {props.receipt ? (
          <dl className="space-y-2 border-t p-4" data-testid="upgrade-receipt">
            <div className="flex justify-between gap-4">
              <dt className="text-foreground/80">{props.receipt.plan}</dt>
              <dd className="tabular-nums">{props.receipt.price}</dd>
            </div>
            {props.receipt.tax ? (
              <div className="flex justify-between gap-4">
                <dt className="text-foreground/80">Tax</dt>
                <dd className="tabular-nums">{props.receipt.tax}</dd>
              </div>
            ) : null}
            {props.receipt.paid ? (
              <div className="flex items-baseline justify-between gap-4">
                <dt className="font-medium">Paid today</dt>
                <dd className="text-lg font-semibold tabular-nums">
                  {props.receipt.paid}
                </dd>
              </div>
            ) : null}
            <p className="text-xs text-foreground/80">{props.receipt.renews}</p>
          </dl>
        ) : null}
      </div>
      <div className="motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-900 motion-safe:fill-mode-both motion-safe:delay-1600">
        <Button size="lg" onClick={props.onContinue}>
          Go to MCPJam
        </Button>
      </div>
      {props.children}
    </section>
  );
}

export function ProcessingLabel() {
  return (
    <>
      <Loader2 className="size-4 animate-spin" aria-hidden />
      Processing payment…
    </>
  );
}

/** Under a "Processing payment…" button; after 30 s, says the buyer can leave. */
export function ProcessingNote() {
  const [slow, setSlow] = useState(false);
  return (
    <div className="text-xs text-foreground/80" role="status">
      {slow ? (
        <p className="animate-in fade-in" data-testid="upgrade-processing-slow">
          Stripe hasn't confirmed your payment yet. You can leave this page;
          your plan switches once it's confirmed. If it hasn't in a few days,
          email support@mcpjam.com.
        </p>
      ) : (
        <p
          className="animate-out fade-out fill-mode-forwards"
          style={{ animationDelay: "30s" }}
          onAnimationEnd={() => setSlow(true)}
        >
          This usually takes a few seconds. Bank payments can take a few days.
        </p>
      )}
    </div>
  );
}

/** After a redirect-based payment, until the org reads the new plan. */
export function ProcessingPayment(props: { action: React.ReactNode }) {
  return (
    <section className="space-y-3" data-testid="upgrade-processing">
      <Button className="w-full" size="lg" disabled>
        <ProcessingLabel />
      </Button>
      <ProcessingNote />
      {props.action}
    </section>
  );
}
