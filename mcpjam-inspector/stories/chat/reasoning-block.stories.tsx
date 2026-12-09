import type { Meta, StoryObj } from "@storybook/react-vite";
import { useRef, useState } from "react";
import { Button } from "@mcpjam/design-system/button";
import {
  ReasoningBlock,
  type ReasoningBlockProps,
} from "@/components/chat-v2/thread/parts/reasoning-block";
import { MCPJamMarkIndicator } from "@/lib/client-styles/indicators/mcpjam-mark";
import { ThemePair } from "../_support/theme-pair";
import { REASONING } from "./fixtures";

/**
 * Reasoning block stories. When to use it is on the Overview page
 * (ReasoningBlock.mdx).
 */
const meta = {
  title: "Components/Chat/Reasoning block",
  component: ReasoningBlock,
  parameters: { layout: "padded" },
  args: { text: REASONING, state: "done", durationMs: 7200 },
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
} satisfies Meta<typeof ReasoningBlock>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Done: folded to how long it took. */
export const Done: Story = {};

/** Opened: each step with its title, on a rail. */
export const Open: Story = { args: { defaultOpen: true } };

/** Thinking: the label shimmers and counts; the latest step shows below. */
export const Thinking: Story = {
  args: { state: "streaming", durationMs: undefined },
  render: (args) => <ReasoningBlock {...args} startedAt={Date.now() - 3000} />,
};

/**
 * Waiting: before any reasoning arrives, only the breathing dot and the
 * count show. This is the state that can stand in for the three-dot loader.
 */
export const Waiting: Story = {
  args: { text: "", state: "streaming", durationMs: undefined },
  render: (args) => <ReasoningBlock {...args} startedAt={Date.now() - 2000} />,
};

/** Today's three-dot loader beside the waiting state that could replace it. */
export const ReplacesDots: Story = {
  globals: { theme: "light" },
  parameters: { layout: "fullscreen" },
  render: () => (
    <ThemePair className="[&>*:not(p)]:max-w-md">
      <MCPJamMarkIndicator />
      <ReasoningBlock text="" state="streaming" startedAt={Date.now() - 2000} />
    </ThemePair>
  ),
};

const STEPS = REASONING.split(/\n\s*\n/);
const STEP_MS = 1800;

function LiveReplay() {
  const [props, setProps] = useState<ReasoningBlockProps>({
    text: REASONING,
    state: "done",
    durationMs: STEPS.length * STEP_MS,
  });
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const replay = () => {
    timers.current.forEach(clearTimeout);
    const startedAt = Date.now();
    timers.current = STEPS.map((_, index) =>
      setTimeout(
        () =>
          setProps({
            text: STEPS.slice(0, index + 1).join("\n\n"),
            state: "streaming",
            startedAt,
          }),
        index * STEP_MS,
      ),
    );
    timers.current.push(
      setTimeout(
        () =>
          setProps({
            text: REASONING,
            state: "done",
            durationMs: Date.now() - startedAt,
          }),
        STEPS.length * STEP_MS,
      ),
    );
  };
  return (
    <div className="flex flex-col items-start gap-3">
      <Button size="sm" variant="outline" onClick={replay}>
        Replay
      </Button>
      <ReasoningBlock {...props} />
    </div>
  );
}

/** Replays a reply: thinks through three steps, then folds. */
export const Live: Story = { render: () => <LiveReplay /> };

/** Light and dark: thinking, done and opened. */
export const LightAndDark: Story = {
  globals: { theme: "light" },
  parameters: { layout: "fullscreen" },
  render: () => (
    <ThemePair className="[&>*:not(p)]:max-w-md">
      <ReasoningBlock
        text={STEPS.slice(0, 2).join("\n\n")}
        state="streaming"
        startedAt={Date.now() - 4000}
      />
      <ReasoningBlock text={REASONING} state="done" durationMs={7200} />
      <ReasoningBlock
        text={REASONING}
        state="done"
        durationMs={7200}
        defaultOpen
      />
    </ThemePair>
  ),
};
