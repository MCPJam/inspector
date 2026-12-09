import type { Meta, StoryObj } from "@storybook/react-vite";
import { useRef, useState } from "react";
import { Button } from "@mcpjam/design-system/button";
import {
  ToolCallGroup,
  type ToolCallGroupItem,
} from "@/components/chat-v2/thread/parts/tool-call-group";
import { ThemePair } from "../_support/theme-pair";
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

function LiveReplay() {
  const [calls, setCalls] = useState<ToolCallGroupItem[]>(TOOL_CALLS);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const replay = () => {
    timers.current.forEach(clearTimeout);
    timers.current = TOOL_CALLS.flatMap((call, index) => [
      setTimeout(
        () =>
          setCalls([
            ...TOOL_CALLS.slice(0, index),
            { ...call, status: "running", durationMs: undefined },
          ]),
        index * 1100,
      ),
    ]);
    timers.current.push(
      setTimeout(() => setCalls(TOOL_CALLS), TOOL_CALLS.length * 1100),
    );
  };
  return (
    <div className="flex flex-col items-start gap-3">
      <Button size="sm" variant="outline" onClick={replay}>
        Replay
      </Button>
      <div className="w-full">
        <ToolCallGroup calls={calls} />
      </div>
    </div>
  );
}

/** Replays a turn: each call runs in turn, then the row settles. */
export const Live: Story = { render: () => <LiveReplay /> };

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
