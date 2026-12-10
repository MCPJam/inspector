import type { Meta, StoryObj } from "@storybook/react-vite";
import { AlertTriangle, Check, ChevronRight, Clock, Info, X } from "lucide-react";
import { StatusPill } from "@mcpjam/design-system/status-pill";
import { ThemePair } from "../_support/theme-pair";

/**
 * Status pill stories. When to use it is on the Overview page (StatusPill.mdx).
 */
const meta = {
  title: "Components/Status pill",
  component: StatusPill,
  parameters: { layout: "padded" },
  argTypes: {
    tone: {
      control: "select",
      options: [
        "neutral",
        "info",
        "success",
        "warning",
        "pending",
        "destructive",
      ],
    },
  },
} satisfies Meta<typeof StatusPill>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    tone: "info",
    children: "1 suggested",
  },
};

export const AllTones: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      <StatusPill tone="neutral">40 not applicable</StatusPill>
      <StatusPill tone="info">1 suggested</StatusPill>
      <StatusPill tone="success">
        <Check aria-hidden="true" strokeWidth={3} />3 passed
      </StatusPill>
      <StatusPill tone="warning">2 warnings</StatusPill>
      <StatusPill tone="pending">1 pending</StatusPill>
      <StatusPill tone="destructive">2 failed</StatusPill>
    </div>
  ),
};

export const WithIcons: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      <StatusPill tone="info">
        <Info aria-hidden="true" />1 suggested
      </StatusPill>
      <StatusPill tone="success">
        <Check aria-hidden="true" strokeWidth={3} />3 passed
      </StatusPill>
      <StatusPill tone="warning">
        <AlertTriangle aria-hidden="true" />2 warnings
      </StatusPill>
      <StatusPill tone="pending">
        <Clock aria-hidden="true" />1 running
      </StatusPill>
      <StatusPill tone="destructive">
        <X aria-hidden="true" strokeWidth={3} />2 failed
      </StatusPill>
    </div>
  ),
};

export const InHeader: Story = {
  render: () => (
    <div className="max-w-2xl rounded-lg border border-border bg-popover p-4">
      <div className="flex items-center gap-3">
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="text-sm font-semibold">Additional enhancements</span>
        <StatusPill tone="info">1 suggested</StatusPill>
        <StatusPill tone="success" className="-ml-1.5">
          <Check aria-hidden="true" strokeWidth={3} />3 passed
        </StatusPill>
      </div>
      <p className="mt-1 pl-7 text-sm text-muted-foreground">
        None of these fail a check. Suggested (SHOULD) means the spec asks for
        it. Optional (MAY) means it helps but the spec doesn't require it.
      </p>
    </div>
  ),
};

export const LightAndDark: Story = {
  parameters: { layout: "fullscreen" },
  globals: { theme: "light" },
  render: () => (
    <ThemePair>
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill tone="neutral">40 not applicable</StatusPill>
        <StatusPill tone="info">1 suggested</StatusPill>
        <StatusPill tone="success">
          <Check aria-hidden="true" strokeWidth={3} />3 passed
        </StatusPill>
        <StatusPill tone="warning">2 warnings</StatusPill>
        <StatusPill tone="pending">1 pending</StatusPill>
        <StatusPill tone="destructive">2 failed</StatusPill>
      </div>
      <div className="rounded-lg border border-border bg-popover p-4">
        <div className="flex items-center gap-3">
          <ChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
          <span className="text-sm font-semibold">Additional enhancements</span>
          <StatusPill tone="info">1 suggested</StatusPill>
          <StatusPill tone="success" className="-ml-1.5">
            <Check aria-hidden="true" strokeWidth={3} />3 passed
          </StatusPill>
        </div>
      </div>
    </ThemePair>
  ),
};
