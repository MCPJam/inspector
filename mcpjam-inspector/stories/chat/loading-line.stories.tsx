import type { Meta, StoryObj } from "@storybook/react-vite";
import { LoadingLine } from "@/components/chat-v2/shared/loading-line";
import { ThemePair } from "../_support/theme-pair";

/**
 * A wait with no output yet, such as a harness computer starting: a moving
 * grid, what is happening, and how long it has taken. Clients with their own
 * thinking indicator keep it.
 */
const meta = {
  title: "Components/Chat/Loading line",
  component: LoadingLine,
  parameters: { layout: "padded" },
  args: { label: "Starting your computer…" },
} satisfies Meta<typeof LoadingLine>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const LightAndDark: Story = {
  globals: { theme: "light" },
  parameters: { layout: "fullscreen", chromatic: { disableSnapshot: true } },
  render: (args) => (
    <ThemePair>
      <LoadingLine {...args} />
      <LoadingLine label="Thinking" />
    </ThemePair>
  ),
};
