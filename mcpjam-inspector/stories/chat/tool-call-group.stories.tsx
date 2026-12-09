import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  ToolCallGroup,
  type ToolCallGroupItem,
} from "@/components/chat-v2/thread/parts/tool-call-group";
import { ThemePair } from "../_support/theme-pair";
import { useLoopingFrames } from "../_support/use-looping-frames";
import { TOOL_CALLS } from "./fixtures";

/**
 * Tool call group stories. When to use it is on the Overview page
 * (ToolCallGroup.mdx).
 */
const meta = {
  title: "Components/Chat/Tool call group",
  component: ToolCallGroup,
  parameters: { layout: "padded" },
  args: { calls: TOOL_CALLS },
  decorators: [
    (Story, { parameters }) =>
      parameters.layout === "fullscreen" ? (
        <Story />
      ) : (
        <div className="max-w-md">
          <Story />
        </div>
      ),
  ],
} satisfies Meta<typeof ToolCallGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Finished: one row, the tools' marks, the count and the total time. */
export const Done: Story = {};

/** Opened: each call in plain words; open one for its input and output. */
export const Open: Story = { args: { defaultOpen: true } };

/** A call is running: the row names it and the label shimmers. */
export const Running: Story = {
  args: {
    calls: [
      ...TOOL_CALLS.slice(0, 2),
      { ...TOOL_CALLS[2], status: "running", durationMs: undefined },
    ],
  },
};

/** A failed call is counted in the label and shows its error when opened. */
export const WithFailure: Story = {
  args: {
    defaultOpen: true,
    calls: [
      ...TOOL_CALLS.slice(0, 2),
      {
        ...TOOL_CALLS[2],
        status: "error",
        output: undefined,
        errorText: "Permission denied for table sessions.",
      },
    ],
  },
};

const LIVE_FRAMES: (readonly [number, ToolCallGroupItem[]])[] = [
  ...TOOL_CALLS.map(
    (call, index) =>
      [
        1100,
        [
          ...TOOL_CALLS.slice(0, index),
          { ...call, status: "running", durationMs: undefined },
        ],
      ] as const,
  ),
  [2600, TOOL_CALLS],
];

function LiveLoop() {
  const { frame } = useLoopingFrames(LIVE_FRAMES);
  return <ToolCallGroup calls={frame} />;
}

/** A turn on a loop, light and dark: each call runs, then the row settles. */
export const Live: Story = {
  globals: { theme: "light" },
  parameters: { layout: "fullscreen", chromatic: { disableSnapshot: true } },
  render: () => (
    <ThemePair className="[&>*:not(p)]:max-w-md">
      <LiveLoop />
    </ThemePair>
  ),
};

/** Light and dark, closed and open. */
export const LightAndDark: Story = {
  globals: { theme: "light" },
  parameters: { layout: "fullscreen" },
  render: () => (
    <ThemePair className="[&>*:not(p)]:max-w-md">
      <ToolCallGroup
        calls={[
          ...TOOL_CALLS.slice(0, 3),
          { ...TOOL_CALLS[3], status: "running", durationMs: undefined },
        ]}
      />
      <ToolCallGroup calls={TOOL_CALLS} />
      <ToolCallGroup calls={TOOL_CALLS} defaultOpen />
    </ThemePair>
  ),
};
