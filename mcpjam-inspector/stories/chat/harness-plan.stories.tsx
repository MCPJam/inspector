import type { Meta, StoryObj } from "@storybook/react-vite";
import { HarnessPlanPart } from "@/components/chat-v2/thread/parts/harness-plan-part";
import type { HarnessPlanInfo } from "@/shared/harness-session";
import { ThemePair } from "../_support/theme-pair";
import { useLoopingFrames } from "../_support/use-looping-frames";

const STEPS = [
  "Read the connection code",
  "Reuse one database pool",
  "Run the timeout tests",
];

/** The plan with `done` steps finished and the next one under way. */
function planAt(done: number): HarnessPlanInfo {
  return {
    explanation: "Stop the server from timing out",
    steps: STEPS.map((step, index) => ({
      step,
      status:
        index < done ? "completed" : index === done ? "inProgress" : "pending",
    })),
  };
}

/**
 * The agent's own plan for a turn. The current step moves while the turn runs
 * and holds still if the turn stops there. A finished plan folds to one line.
 */
const meta = {
  title: "Components/Chat/Agent plan",
  component: HarnessPlanPart,
  parameters: { layout: "padded" },
  args: { plan: planAt(1) },
} satisfies Meta<typeof HarnessPlanPart>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Stopped: Story = {};
export const Finished: Story = { args: { plan: planAt(STEPS.length) } };

const FRAMES: (readonly [number, HarnessPlanInfo])[] = [0, 1, 2, 3].map(
  (done) => [1800, planAt(done)] as const,
);

function RunLoop() {
  const { frame } = useLoopingFrames(FRAMES);
  return <HarnessPlanPart plan={frame} live />;
}

/** A plan from its first step to folded. */
export const Running: Story = {
  parameters: { chromatic: { disableSnapshot: true } },
  render: () => <RunLoop />,
};

export const LightAndDark: Story = {
  globals: { theme: "light" },
  parameters: { layout: "fullscreen", chromatic: { disableSnapshot: true } },
  render: () => (
    <ThemePair>
      <HarnessPlanPart plan={planAt(1)} live />
      <HarnessPlanPart plan={planAt(1)} />
      <HarnessPlanPart plan={planAt(STEPS.length)} />
    </ThemePair>
  ),
};
