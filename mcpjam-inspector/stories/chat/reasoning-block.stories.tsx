import type { Meta, StoryObj } from "@storybook/react-vite";
import { ReasoningBlock } from "@/components/chat-v2/thread/parts/reasoning-block";
import { MCPJamMarkIndicator } from "@/lib/client-styles/indicators/mcpjam-mark";
import { ThemePair } from "../_support/theme-pair";
import { useLoopingFrames } from "../_support/use-looping-frames";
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
 * Waiting: before any reasoning arrives, only the breathing dot and the label
 * show. MCPJam's thinking indicator renders exactly this.
 */
export const Waiting: Story = {
  args: { text: "", state: "streaming", durationMs: undefined },
};

const STEPS = REASONING.split(/\n\s*\n/);
const WAIT_MS = 1500;
const STEP_MS = 1600;
const ANSWER =
  "Your server answers the first call, then stalls because each request opens a new database pool. Reuse one pool and the timeouts stop.";

type Phase =
  | { kind: "waiting" }
  | { kind: "thinking"; text: string }
  | { kind: "done"; answer: boolean };

const PHASES: (readonly [number, Phase])[] = [
  [WAIT_MS, { kind: "waiting" }],
  ...STEPS.map(
    (_, index) =>
      [
        STEP_MS,
        { kind: "thinking", text: STEPS.slice(0, index + 1).join("\n\n") },
      ] as const,
  ),
  [700, { kind: "done", answer: false }],
  [4000, { kind: "done", answer: true }],
];

function ReplyLoop() {
  const { frame, loopStartedAt } = useLoopingFrames(PHASES);
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="self-end rounded-2xl bg-muted px-3 py-2">
        Why does my server time out?
      </p>
      {frame.kind === "waiting" ? (
        <MCPJamMarkIndicator />
      ) : (
        <ReasoningBlock
          text={frame.kind === "thinking" ? frame.text : REASONING}
          state={frame.kind === "thinking" ? "streaming" : "done"}
          startedAt={loopStartedAt + WAIT_MS}
          durationMs={
            frame.kind === "done" ? STEPS.length * STEP_MS : undefined
          }
        />
      )}
      {frame.kind === "done" && frame.answer && (
        <p className="chat-text-swap leading-6">{ANSWER}</p>
      )}
    </div>
  );
}

/**
 * A reply end to end, light and dark: the thinking indicator, reasoning
 * streaming under a live count, the fold to "Thought for Ns", then the answer.
 */
export const ThinkingToAnswer: Story = {
  globals: { theme: "light" },
  parameters: { layout: "fullscreen", chromatic: { disableSnapshot: true } },
  render: () => (
    <ThemePair className="[&>*:not(p)]:max-w-md">
      <ReplyLoop />
    </ThemePair>
  ),
};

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
