import type { Meta, StoryObj } from "@storybook/react-vite";
import { ToolApprovalCard } from "@/components/chat-v2/thread/parts/tool-approval-card";
import { ThemePair } from "../_support/theme-pair";

/**
 * A tool call waiting for Approve or Deny, in the grouped tool call's style.
 * Approve and Deny wrap under the call when the transcript is narrow.
 */
const meta = {
  title: "Components/Chat/Tool approval card",
  component: ToolApprovalCard,
  parameters: { layout: "padded" },
  args: {
    displayLabel: "search_mcp_jam_documentation",
    paramCount: 1,
    hasInput: true,
    inputData: { query: "run swarms against a local MCP server" },
    visualState: "pending",
    onDecision: () => {},
  },
} satisfies Meta<typeof ToolApprovalCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Waiting on the person in a wide transcript: one row. */
export const Pending: Story = {
  decorators: [
    (Story) => (
      <div className="max-w-xl">
        <Story />
      </div>
    ),
  ],
};

/** The narrowest Ask panel and a phone: Approve and Deny move under the call. */
export const Narrow: Story = {
  render: (args) => (
    <div className="flex flex-col gap-3">
      {[400, 320, 260].map((width) => (
        <div key={width} style={{ width }}>
          <ToolApprovalCard {...args} />
        </div>
      ))}
    </div>
  ),
};

/** Approved and denied, after the decision. */
export const Decided: Story = {
  render: (args) => (
    <div className="flex max-w-md flex-col gap-3">
      <ToolApprovalCard {...args} visualState="approved" />
      <ToolApprovalCard {...args} visualState="denied" />
    </div>
  ),
};

/** Light and dark, wide and narrow. */
export const LightAndDark: Story = {
  globals: { theme: "light" },
  parameters: { layout: "fullscreen" },
  render: (args) => (
    <ThemePair className="[&>*:not(p)]:max-w-md">
      <ToolApprovalCard {...args} />
      <div className="w-72">
        <ToolApprovalCard {...args} harnessTarget="http://localhost:3000/mcp" />
      </div>
      <ToolApprovalCard {...args} visualState="approved" />
    </ThemePair>
  ),
};
