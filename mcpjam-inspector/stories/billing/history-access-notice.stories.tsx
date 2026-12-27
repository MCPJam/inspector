import type { Meta, StoryObj } from "@storybook/react-vite";
import { ConvexError } from "convex/values";
import { MessageSquare } from "lucide-react";
import {
  HistoryAccessErrorBoundary,
  HistoryAccessNotice,
  setFreeHistoryAccessState,
} from "@/components/billing/HistoryAccessNotice";
import {
  HISTORY_ACCESS_LIMITED_ERROR_CODE,
  HISTORY_ACCESS_UPGRADE_COPY,
} from "@/lib/billing-entitlements";
import { ThemePair } from "../_support/theme-pair";

const meta = {
  title: "Billing/History access notice",
  component: HistoryAccessNotice,
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    globals: { theme: "light" },
    docs: {
      description: {
        component:
          "Built on `@mcpjam/design-system/alert` (`Alert`) and `@mcpjam/design-system/button` (`Button variant=\"outline\" size=\"sm\"`). " +
          "Use `variant=\"banner\"` across wide history lists (Evals, Swarms, Conformance) and `variant=\"compact\"` in narrow sidebars (Playground Sessions, User Testing Sessions). " +
          "Pass `context=\"empty\"` when no runs exist in the 7-day window and omit any redundant empty-state illustration below it. " +
          "Wrap direct-link history detail routes in `HistoryAccessErrorBoundary`. " +
          "Copy uses `text-pretty` and concise wording to avoid hanging words and never uses em dashes.",
      },
    },
  },
  decorators: [
    (Story) => {
      setFreeHistoryAccessState({
        organizationId: "org_demo_free",
        isLimited: true,
      });
      return <Story />;
    },
  ],
} satisfies Meta<typeof HistoryAccessNotice>;

export default meta;
type Story = StoryObj<typeof meta>;

export const BannerInHistoryList: Story = {
  render: () => (
    <ThemePair>
      <div className="space-y-3 rounded-lg border border-border bg-card p-4">
        <div className="flex items-center justify-between">
          <span className="text-sm font-semibold text-foreground">
            Eval runs
          </span>
          <span className="text-xs text-muted-foreground">Free plan</span>
        </div>
        <HistoryAccessNotice />
        <div className="divide-y divide-border rounded-md border border-border text-xs">
          <div className="flex items-center justify-between px-3 py-2">
            <span className="font-medium text-foreground">
              checkout-tools-v2
            </span>
            <span className="text-muted-foreground">2 days ago</span>
          </div>
          <div className="flex items-center justify-between px-3 py-2">
            <span className="font-medium text-foreground">
              auth-smoke-suite
            </span>
            <span className="text-muted-foreground">5 days ago</span>
          </div>
        </div>
      </div>
    </ThemePair>
  ),
};

export const CompactInSidebar: Story = {
  render: () => (
    <ThemePair>
      <div className="w-72 space-y-2 rounded-lg border border-border bg-sidebar p-3">
        <div className="flex items-center gap-1.5 px-1 text-xs font-semibold text-muted-foreground">
          <MessageSquare className="h-3.5 w-3.5" />
          <span>Playground history</span>
        </div>
        <HistoryAccessNotice variant="compact" />
        <div className="space-y-1 text-xs">
          <div className="rounded-md bg-accent/60 px-2.5 py-1.5 font-medium text-foreground">
            Debug Stripe MCP auth
          </div>
          <div className="rounded-md px-2.5 py-1.5 text-muted-foreground">
            Test linear issue tools
          </div>
        </div>
      </div>
    </ThemePair>
  ),
};

export const EmptyHistoryState: Story = {
  render: () => (
    <ThemePair>
      <div className="rounded-lg border border-border bg-card p-4">
        <HistoryAccessNotice context="empty" />
      </div>
    </ThemePair>
  ),
};

function ExpiredRunLink(): null {
  throw new ConvexError({
    code: HISTORY_ACCESS_LIMITED_ERROR_CODE,
    message: HISTORY_ACCESS_UPGRADE_COPY,
  });
}

export const BlockedDirectLink: Story = {
  render: () => (
    <ThemePair>
      <div className="rounded-lg border border-border bg-card">
        <HistoryAccessErrorBoundary>
          <ExpiredRunLink />
        </HistoryAccessErrorBoundary>
      </div>
    </ThemePair>
  ),
};

export const ComparePlansRows: Story = {
  render: () => (
    <ThemePair>
      <div className="overflow-hidden rounded-lg border border-border bg-card text-xs">
        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b border-border bg-muted/40 text-left text-muted-foreground">
              <th className="px-3 py-2 font-medium">Feature</th>
              <th className="px-3 py-2 font-medium">Free</th>
              <th className="px-3 py-2 font-medium">Pro</th>
              <th className="px-3 py-2 font-medium">Team</th>
              <th className="px-3 py-2 font-medium">Enterprise</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border text-foreground">
            <tr>
              <td className="px-3 py-2 font-medium">Eval history</td>
              <td className="px-3 py-2">7 days</td>
              <td className="px-3 py-2">Unlimited</td>
              <td className="px-3 py-2">Unlimited</td>
              <td className="px-3 py-2">Unlimited</td>
            </tr>
            <tr>
              <td className="px-3 py-2 font-medium">Traces history</td>
              <td className="px-3 py-2">7 days</td>
              <td className="px-3 py-2">Unlimited</td>
              <td className="px-3 py-2">Unlimited</td>
              <td className="px-3 py-2">Unlimited</td>
            </tr>
          </tbody>
        </table>
      </div>
    </ThemePair>
  ),
};
