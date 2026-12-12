import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Button } from "@mcpjam/design-system/button";
import { UpgradeLayout } from "@/components/billing/upgrade/UpgradeLayout";
import { UpgradeChecklist } from "@/components/billing/upgrade/UpgradeSummary";
import { UpgradeSuccess } from "@/components/billing/upgrade/UpgradeSuccess";
import type { UpgradeBenefit } from "@/components/billing/upgrade/upgrade-benefits";

/**
 * The /upgrade page at the moment payment lands: the summary column slides
 * away and the success card glides to the center. Press "Pay" to replay it.
 */
const meta = {
  title: "Billing/Upgrade success",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const items: UpgradeBenefit[] = [
  {
    key: "credits",
    title: "50,000 credits every month",
    body: "10× Pro, for hosted models and MCPJam usage across your organization.",
  },
  {
    key: "rollover",
    title: "Unused credits roll over",
    body: "Carry up to 100,000 credits into the next month.",
  },
  {
    key: "top_up",
    title: "Cheaper top-ups",
    body: "Extra credits cost 10% less than on Pro.",
  },
  {
    key: "support",
    title: "Priority support",
    body: "Your requests go to the front of the queue.",
  },
];

function Demo() {
  const [paid, setPaid] = useState(false);
  return (
    <UpgradeLayout
      collapsed={paid}
      summary={
        <>
          <header className="space-y-2">
            <h1 className="text-2xl font-semibold tracking-tight">
              Upgrade to Team
            </h1>
            <p className="text-sm text-foreground/80">
              Everything in Pro, plus:
            </p>
          </header>
          <UpgradeChecklist items={items} />
        </>
      }
      payment={
        paid ? (
          <UpgradeSuccess
            planName="Team"
            items={items}
            receipt={{
              plan: "Team, 1 month",
              price: "$249.00",
              paid: "$219.98",
              tax: null,
              renews:
                "Renews at $249.00 per month. Manage it anytime in Billing.",
            }}
            onContinue={() => setPaid(false)}
          />
        ) : (
          <section className="space-y-4">
            <h2 className="text-lg font-semibold">Confirm your change</h2>
            <Button size="lg" onClick={() => setPaid(true)}>
              Pay $219.98
            </Button>
          </section>
        )
      }
    />
  );
}

export const PaymentLands: Story = { render: () => <Demo /> };
