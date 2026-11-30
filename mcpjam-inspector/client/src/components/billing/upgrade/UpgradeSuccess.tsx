import { Check } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import type { UpgradeBenefit } from "./upgrade-benefits";

/** Shown once the org reads the new plan: the payoff for paying. */
export function UpgradeSuccess(props: {
  planName: string;
  items: UpgradeBenefit[];
  onContinue: () => void;
  children?: React.ReactNode;
}) {
  return (
    <section className="space-y-6" data-testid="upgrade-success">
      <div className="relative grid size-14 place-items-center">
        <span
          aria-hidden
          className="absolute inset-0 rounded-full bg-success/20 motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-150 motion-safe:duration-700"
        />
        <span className="relative grid size-11 place-items-center rounded-full bg-success text-success-foreground motion-safe:animate-in motion-safe:zoom-in-50 motion-safe:duration-500">
          <Check className="size-6" strokeWidth={3} aria-hidden />
        </span>
      </div>
      <div className="space-y-2">
        <h2 className="text-2xl font-semibold tracking-tight">
          Welcome to {props.planName}
        </h2>
        <p className="text-sm text-foreground/80">
          Your plan is active, and everything below is ready to use now.
        </p>
      </div>
      {props.items.length > 0 ? (
        <ul className="grid gap-2 rounded-lg border bg-card p-4 text-sm motion-safe:animate-in motion-safe:fade-in motion-safe:delay-300 motion-safe:duration-500 motion-safe:fill-mode-both">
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
      <Button size="lg" onClick={props.onContinue}>
        Go to MCPJam
      </Button>
      {props.children}
    </section>
  );
}
